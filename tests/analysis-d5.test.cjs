const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, generateKeyPairSync, sign } = require("node:crypto");

const policiesPromise = import("../server/analysis-d5-policies.mjs");
const tournamentPromise = import("../server/analysis-d5-tournament.mjs");
const fundamentalsPromise = import("../server/analysis-d5-fundamentals.mjs");
const c3Promise = import("../server/analysis-c3-strategy-hypotheses.mjs");
const c7Promise = import("../server/analysis-c7-1-equal-capital-tournament.mjs");
const d2Promise = import("../server/analysis-d2-bank.mjs");
const d4ExecutionPromise = import("../server/analysis-d4-execution.mjs");
const d4LotsPromise = import("../server/analysis-d4-lots.mjs");
const c41Promise = import("../server/analysis-c4-1-venmil-entry-price.mjs");

const BASE_MS = 1_800_000_000_000;
const MARKET = "d5-fixture-spot";
const SOURCE = "d5-fixture-source";
const LICENSE = "local-authorized-fixture";
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const trustedSources = {
  [SOURCE]: {
    enabled: true,
    synthetic: false,
    keyId: "d5-fixture-key",
    publicKey: publicKey.export({ type: "spki", format: "pem" }),
    allowedKinds: ["prospective"],
    allowedLicenses: [LICENSE],
  },
};

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (isObject(value)) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  }
  return value;
}

function stableJson(value) {
  return JSON.stringify(stable(value));
}

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function symbolRow(symbol) {
  return {
    symbol,
    status: "TRADING",
    validFrom: "2025-01-01T00:00:00.000Z",
    validUntil: null,
    lotSize: "0.001",
    tickSize: "0.01",
    minNotional: "5",
    volume24hUsdt: "1000000",
    quoteVersion: "d5-fixture-rules-v1",
  };
}

function d1Envelope(snapshot, seq, receivedMs) {
  const rows = [{ eventType: "book_snapshot", snapshot }];
  const page = {
    version: "analysis-d1-readonly-v1",
    view: "fills",
    sequence: 1,
    scope: { experimentId: "d5-fixture-exp", collectionPeriod: "d5-fixture-period" },
    watermark: receivedMs,
    startedAt: receivedMs - 20,
    cursor: null,
    nextCursor: null,
    done: true,
    hasMore: false,
    counts: { returned: rows.length, duplicatesIgnored: 0, recordsRead: rows.length },
    rows,
  };
  const rawPage = JSON.stringify(page);
  const raw = JSON.stringify({
    version: "analysis-d1-readonly-v1",
    status: "OK",
    readOnly: true,
    selection: "SELECT_ONLY",
    canTrade: false,
    canPromote: false,
    view: "fills",
    scope: page.scope,
    watermark: page.watermark,
    acquisition: {
      requestStartedAt: receivedMs - 20,
      startedAt: receivedMs - 20,
      acquiredAt: receivedMs - 10,
    },
    pacing: { sequence: 1, done: true, previousPageLinked: null },
    page,
    source: { selection: "SELECT_ONLY" },
    rawBytes: { bytes: rawPage, encoding: "utf8" },
    digest: {
      algorithm: "SHA-256",
      rawBodySha256: hash(rawPage),
      pageHash: hash(stableJson(page)),
    },
    evidence: {
      complete: true,
      exactSnapshot: false,
      allowlistOnly: true,
      timeBound: true,
      scopeBound: true,
      zeroRecordPageAccepted: false,
    },
  });
  const receipt = {
    sourceId: SOURCE,
    requestId: `d5-fixture-request-${seq}`,
    sourceSeq: seq,
    sentAt: new Date(receivedMs - 10).toISOString(),
    receivedAt: new Date(receivedMs).toISOString(),
    rawSha256: hash(raw),
    kind: "prospective",
    licenseStatus: "authorized",
    licenseId: LICENSE,
    parserVersion: "d5-test-parser-v1",
    revision: `d5-fixture-revision-${seq}`,
    keyId: "d5-fixture-key",
    symbolUniverse: [symbolRow(snapshot.symbol)],
  };
  receipt.signature = sign(null, Buffer.from(stableJson(receipt)), privateKey).toString("base64");
  return { raw, receipt };
}

async function makeMarketFixture() {
  const { createD2EvidenceBank, createMemoryAppendOnlyStore } = await d2Promise;
  const { createVerifiedBookAtArrival } = await d4ExecutionPromise;
  let nowMs = BASE_MS;
  let seq = 0;
  const sessionId = `d5-session-${Math.random().toString(16).slice(2)}`;
  const bank = createD2EvidenceBank({
    store: createMemoryAppendOnlyStore(),
    trustedSources,
    now: () => nowMs,
  });
  async function book(options = {}) {
    seq += 1;
    const receivedMs = BASE_MS + seq * 1_000;
    nowMs = receivedMs;
    const symbol = options.symbol ?? "AAAUSDT";
    const snapshot = {
      marketId: MARKET,
      symbol,
      sessionId,
      availableAtUs: receivedMs * 1_000,
      retrievedAtUs: receivedMs * 1_000,
      lastUpdateId: options.lastUpdateId ?? seq * 10,
      bids: options.bids ?? [["39.9", "2"], ["39.8", "5"]],
      asks: options.asks ?? [["40", "1"], ["40.1", "5"]],
      depthComplete: true,
      marketRules: {
        symbol,
        status: "TRADING",
        baseCurrency: symbol.replace(/USDT$/, ""),
        quoteCurrency: "USDT",
        lotSize: "0.001",
        tickSize: "0.01",
        minNotional: "5",
        volume24hUsdt: "1000000",
        quoteVersion: "d5-fixture-rules-v1",
        validFromUs: (BASE_MS - 10_000_000) * 1_000,
        validUntilUs: null,
      },
      feeSpec: {
        rate: "0.001",
        commissionAsset: "USDT",
        baseCurrency: symbol.replace(/USDT$/, ""),
        quoteCurrency: "USDT",
        version: "d5-fixture-fee-v1",
      },
    };
    const { raw, receipt } = d1Envelope(snapshot, seq, receivedMs);
    const ingested = await bank.ingest(raw, receipt);
    assert.equal(ingested.status, "OK", JSON.stringify(ingested));
    const verifiedBook = createVerifiedBookAtArrival({
      sourceProof: ingested.sourceProof,
      snapshot,
      expectedIdentity: { marketId: MARKET, symbol, sessionId },
      nowUs: receivedMs * 1_000 + 1_000,
    });
    assert.equal(verifiedBook.status, "OK", verifiedBook.reason);
    return { verifiedBook, sourceProof: ingested.sourceProof, snapshot, receivedMs };
  }
  return { book, sessionId };
}

async function c4Plan(symbol, scanTime, ask = 40, requestedNotionalUsdt = 48.048) {
  const { evaluateC4_1VenmilEntryPrice } = await c41Promise;
  const decisionTime = scanTime + 30_000;
  const stamp = {
    source: "d5-local-fixture",
    version: "v1",
    eventTime: scanTime - 1_000,
    asOf: scanTime,
    availableAt: scanTime + 1_000,
  };
  const input = {
    scope: {
      experimentId: "d5-c4-fixture",
      collectionPeriod: "d5-fixture-period",
      scoreDefinitionId: "d5-score-v1",
    },
    cutoff: decisionTime + 60_000,
    scanTime,
    decisionTime,
    symbol,
    K: { experimentId: "d5-c4-fixture", scanTime, symbol, scanKey: `d5-c4-fixture:${scanTime}` },
    synthetic: false,
    costs: {
      buyFeeRate: 0.001,
      sellFeeRate: 0.001,
      buySlippageRate: 0.0005,
      sellSlippageRate: 0.0005,
      ...stamp,
    },
    filters: { tickSize: 0.01, lotSize: 0.001, minNotional: 5, ...stamp },
    levels: {
      target: { price: ask + 10, basis: "fixture_level", ...stamp },
      stop: { price: ask - 2, basis: "fixture_level", ...stamp },
    },
    quote: { bid: ask - 0.1, ask, ...stamp },
    depth: {
      bids: [[ask - 0.1, 2], [ask - 0.2, 5]],
      asks: [[ask, 2], [ask + 0.1, 5]],
      ...stamp,
    },
    requestedNotionalUsdt,
  };
  const report = evaluateC4_1VenmilEntryPrice(input);
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  return { input, report, canonicalHash: report.canonicalHash, protocolHash: report.protocolHash };
}

function passingIndicators(template) {
  const indicators = Object.fromEntries(template.requiredIndicators.map(id => [id, 1]));
  for (const condition of template.conditions) {
    const leftId = condition.left.indicator;
    const right = condition.right;
    if (right.kind === "constant") {
      const current = indicators[leftId];
      const boundary = right.value;
      if (condition.operator === ">" && current <= boundary) indicators[leftId] = boundary + 1;
      else if (condition.operator === ">=" && current < boundary) indicators[leftId] = boundary;
      else if (condition.operator === "<" && current >= boundary) indicators[leftId] = boundary - 1;
      else if (condition.operator === "<=" && current > boundary) indicators[leftId] = boundary;
    } else {
      const rightId = right.indicator;
      indicators[rightId] ??= 1;
      if (condition.operator === ">") indicators[leftId] = indicators[rightId] + 1;
      else if (condition.operator === ">=") indicators[leftId] = indicators[rightId];
      else if (condition.operator === "<") indicators[leftId] = indicators[rightId] - 1;
      else if (condition.operator === "<=") indicators[leftId] = indicators[rightId];
    }
  }
  return indicators;
}

function failingIndicators(template) {
  const indicators = passingIndicators(template);
  const condition = template.conditions[0];
  const leftId = condition.left.indicator;
  const right = condition.right.kind === "constant"
    ? condition.right.value
    : indicators[condition.right.indicator];
  if (condition.operator === ">") indicators[leftId] = right;
  else if (condition.operator === ">=") indicators[leftId] = right - 1;
  else if (condition.operator === "<") indicators[leftId] = right;
  else if (condition.operator === "<=") indicators[leftId] = right + 1;
  return indicators;
}

function contextFor(ledgerId, {
  event = 1,
  symbol = "AAAUSDT",
  sessionId = "d5-fixture-session",
  plan = null,
  indicators = {},
  regime = "bull",
  extra = {},
} = {}) {
  const scanTime = BASE_MS - 120_000 + event * 1_000;
  return {
    experimentId: "d5-scan-exp",
    scanTime,
    decisionTimeMs: scanTime + 30_000,
    symbol,
    marketId: MARKET,
    sessionId,
    synthetic: true,
    regime,
    indicators,
    marketRules: { lotSize: "0.001" },
    c4Plan: plan,
    ...extra,
    K: { experimentId: "d5-scan-exp", scanTime, symbol },
  };
}

async function decisionsFor(tournament, {
  event = 1,
  targetIds = [],
  sessionId = "d5-fixture-session",
  plan = null,
  targetIndicators = new Map(),
  targetExtras = new Map(),
} = {}) {
  const [policies] = await Promise.all([policiesPromise]);
  return Promise.all(policies.D5_LEDGER_IDS.map(ledgerId => {
    const policy = policies.getD5FrozenPolicy(ledgerId);
    const template = policy.template;
    const isTarget = targetIds.includes(ledgerId);
    const context = contextFor(ledgerId, {
      event,
      sessionId,
      plan,
      indicators: isTarget && template ? targetIndicators.get(ledgerId) ?? passingIndicators(template) : {},
      extra: targetExtras.get(ledgerId) ?? {},
    });
    return policies.decide(policy, context, tournament.ledgers[ledgerId]);
  }));
}

test("D5 preserves C7.1 order and gives each of 13 ledgers an independent 1000 USDT lot state", async () => {
  const [{ D5_LEDGER_IDS, createAllD5LedgerStates }, c7] = await Promise.all([
    policiesPromise,
    c7Promise,
  ]);
  assert.deepEqual(D5_LEDGER_IDS, c7.C7_1_LEDGER_IDS);
  const created = createAllD5LedgerStates();
  assert.equal(created.status, "OK");
  assert.equal(created.ledgerIds.length, 13);
  for (const ledgerId of D5_LEDGER_IDS) {
    assert.equal(created.ledgers[ledgerId].lotState.initialCapitalUsdtExact, "1000");
    assert.equal(created.ledgers[ledgerId].lotState.freeCashUsdtExact, "1000");
    assert.equal(created.ledgers[ledgerId].canTrade, false);
    assert.equal(created.ledgers[ledgerId].canPromote, false);
  }
  assert.notStrictEqual(created.ledgers[D5_LEDGER_IDS[0]].lotState, created.ledgers[D5_LEDGER_IDS[1]].lotState);
});

test("D5 uses the exact ten frozen C3.1 templates and evaluates pass/fail examples without changing them", async () => {
  const [policies, c3] = await Promise.all([policiesPromise, c3Promise]);
  assert.equal(policies.D5_LEDGER_IDS.length, 13);
  for (let index = 0; index < c3.HYPOTHESIS_TEMPLATES.length; index += 1) {
    const template = c3.HYPOTHESIS_TEMPLATES[index];
    const policy = policies.getD5FrozenPolicy(policies.D5_LEDGER_IDS[index + 1]);
    assert.strictEqual(policy.template, template);
    assert.equal(policy.ledgerId, c3.HYPOTHESIS_TEMPLATE_IDS[index]);
    assert.equal(policies.evaluateFrozenTemplate(template, {
      regime: template.allowedRegimes[0],
      indicators: passingIndicators(template),
    }).status, "PASS", template.hypothesisId);
    assert.equal(policies.evaluateFrozenTemplate(template, {
      regime: template.allowedRegimes[0],
      indicators: failingIndicators(template),
    }).status, "FAIL", template.hypothesisId);
    assert.equal(template.canTrade, false);
    assert.equal(template.canChangePolicy, false);
  }
});

test("D5 missing/conflicting inputs stay UNKNOWN, champion parity is unknown, and external order lists are rejected", async () => {
  const [policies, tournamentApi] = await Promise.all([policiesPromise, tournamentPromise]);
  const created = tournamentApi.createD5TournamentState();
  assert.equal(created.status, "OK");
  const champion = policies.getD5FrozenPolicy(policies.D5_LEDGER_IDS[0]);
  const championContext = contextFor(champion.ledgerId);
  const championDecision = policies.decide(champion, championContext, created.state.ledgers[champion.ledgerId]);
  assert.equal(championDecision.parity, "UNKNOWN");
  assert.equal(championDecision.wouldBuy, "UNKNOWN");
  assert.equal(championDecision.intent, null);

  const hypothesisId = policies.D5_LEDGER_IDS[1];
  const policy = policies.getD5FrozenPolicy(hypothesisId);
  const missingContext = contextFor(hypothesisId);
  const missing = policies.decide(policy, missingContext, created.state.ledgers[hypothesisId]);
  assert.equal(missing.wouldBuy, "UNKNOWN");
  assert.equal(missing.intent, null);
  const mismatchId = policies.D5_LEDGER_IDS[3];
  const mismatchContext = contextFor(mismatchId);
  const mismatchedK = policies.decide(policies.getD5FrozenPolicy(mismatchId), {
    ...mismatchContext,
    K: { ...mismatchContext.K, scanTime: BASE_MS },
  }, created.state.ledgers[mismatchId]);
  assert.equal(mismatchedK.status, "ABSTAIN");
  assert.equal(mismatchedK.reason, "decision_key_or_time_invalid");

  const nextId = policies.D5_LEDGER_IDS[2];
  const external = policies.decide(
    policies.getD5FrozenPolicy(nextId),
    contextFor(nextId, { extra: { orders: [{ side: "buy", quantity: "1" }] } }),
    created.state.ledgers[nextId],
  );
  assert.equal(external.status, "ABSTAIN");
  assert.equal(external.reason, "external_order_list_forbidden");
  assert.equal(policies.isD5Decision(external), false);
});

test("D5 same K is idempotent and a changed decision time for the same K abstains", async () => {
  const [policies, tournamentApi, c3] = await Promise.all([
    policiesPromise,
    tournamentPromise,
    c3Promise,
  ]);
  const created = tournamentApi.createD5TournamentState();
  const ledgerId = policies.D5_LEDGER_IDS[1];
  const policy = policies.getD5FrozenPolicy(ledgerId);
  const template = c3.HYPOTHESIS_TEMPLATES[0];
  const context = contextFor(ledgerId, { indicators: passingIndicators(template) });
  const first = policies.decide(policy, context, created.state.ledgers[ledgerId]);
  const replay = policies.decide(policy, context, created.state.ledgers[ledgerId]);
  assert.strictEqual(replay, first);
  const changedTime = policies.decide(policy, {
    ...context,
    decisionTimeMs: context.decisionTimeMs + 1,
  }, created.state.ledgers[ledgerId]);
  assert.equal(changedTime.status, "ABSTAIN");
  assert.equal(changedTime.reason, "same_K_conflicting_decision_time");
});

test("D5 blocks DCA outside capital and Grid sales without inventory", async () => {
  const policies = await policiesPromise;
  const created = await policies.createAllD5LedgerStates();
  const dca = policies.getD5FrozenPolicy(policies.D5_LEDGER_IDS.at(-2));
  const dcaDecision = policies.decide(dca, contextFor(dca.ledgerId, {
    extra: { dcaTrigger: true, externalCapitalUsdt: "100" },
  }), created.ledgers[dca.ledgerId]);
  assert.equal(dcaDecision.status, "ABSTAIN");
  assert.equal(dcaDecision.reason, "dca_external_capital_forbidden");

  const grid = policies.getD5FrozenPolicy(policies.D5_LEDGER_IDS.at(-1));
  const gridDecision = policies.decide(grid, contextFor(grid.ledgerId, {
    extra: { gridTrigger: "sell" },
  }), created.ledgers[grid.ledgerId]);
  assert.equal(gridDecision.status, "ABSTAIN");
  assert.equal(gridDecision.reason, "grid_sell_requires_owned_inventory");
  assert.equal(gridDecision.wouldSell, "NO");
});

test("D5 same-ledger split orders cannot consume more than 1 ask; another ledger has an independent 1-unit depth map", async () => {
  const [policies, tournamentApi, c3, fixture] = await Promise.all([
    policiesPromise,
    tournamentPromise,
    c3Promise,
    makeMarketFixture(),
  ]);
  const { verifiedBook } = await fixture.book({
    bids: [["38.0", "2"], ["37.9", "5"]],
    asks: [["38.1", "1"]],
  });
  const plan = await c4Plan("AAAUSDT", BASE_MS - 119_000, 38.1, 48.048);
  const leftId = policies.D5_LEDGER_IDS[1];
  const rightId = policies.D5_LEDGER_IDS[2];
  const leftTemplate = c3.HYPOTHESIS_TEMPLATES[0];
  const rightTemplate = c3.HYPOTHESIS_TEMPLATES[1];
  const tournament = tournamentApi.createD5TournamentState().state;
  const decisions = await decisionsFor(tournament, {
    targetIds: [leftId, rightId],
    sessionId: verifiedBook.identity.sessionId,
    plan,
    targetIndicators: new Map([
      [leftId, passingIndicators(leftTemplate)],
      [rightId, passingIndicators(rightTemplate)],
    ]),
  });
  const left = decisions.find(decision => decision.ledgerId === leftId);
  assert.equal(left.status, "SYNTHETIC_READY");
  assert.equal(left.intent.slices.length, 2);
  assert.deepEqual(left.intent.slices, ["0.6", "0.6"]);
  assert.deepEqual(left.intents.map(intent => intent.quantity), ["0.6", "0.6"]);
  const report = tournamentApi.runD5TournamentScan(tournament, decisions, [verifiedBook], BASE_MS * 1_000 + 5_000_000);
  const leftResult = report.ledgerResults.find(row => row.ledgerId === leftId);
  const rightResult = report.ledgerResults.find(row => row.ledgerId === rightId);
  assert.equal(leftResult.executionStatus, "OK", JSON.stringify(leftResult));
  assert.ok(Number(leftResult.filledQuantityExact) <= 1 + 1e-12);
  assert.ok(leftResult.consumedDepth.reduce((sum, level) => sum + Number(level.quantityExact), 0) <= 1 + 1e-12);
  assert.equal(rightResult.executionStatus, "OK", JSON.stringify(rightResult));
  assert.ok(Number(rightResult.filledQuantityExact) <= 1 + 1e-12);
  assert.equal(leftResult.consumedDepth.reduce((sum, level) => sum + Number(level.quantityExact), 0), 1);
  assert.equal(rightResult.consumedDepth.reduce((sum, level) => sum + Number(level.quantityExact), 0), 1);
  assert.notStrictEqual(
    tournament.ledgers[leftId].lotState,
    tournament.ledgers[rightId].lotState,
  );
});

test("D5 exact event replay is idempotent and a new K cannot reuse its consumed snapshot", async () => {
  const [policies, tournamentApi, c3, fixture] = await Promise.all([
    policiesPromise,
    tournamentPromise,
    c3Promise,
    makeMarketFixture(),
  ]);
  const { verifiedBook } = await fixture.book();
  const plan = await c4Plan("AAAUSDT", BASE_MS - 119_000, 38.1, 48.048);
  const ledgerId = policies.D5_LEDGER_IDS[1];
  const tournament = tournamentApi.createD5TournamentState().state;
  const decisions = await decisionsFor(tournament, {
    targetIds: [ledgerId],
    sessionId: verifiedBook.identity.sessionId,
    plan,
    targetIndicators: new Map([[ledgerId, passingIndicators(c3.HYPOTHESIS_TEMPLATES[0])]]),
  });
  const first = tournamentApi.runD5TournamentScan(tournament, decisions, [verifiedBook], BASE_MS * 1_000 + 5_000_000);
  assert.strictEqual(
    tournamentApi.runD5TournamentScan(tournament, decisions, [verifiedBook], BASE_MS * 1_000 + 5_000_000),
    first,
  );
  const repeatedSnapshot = await fixture.book({
    lastUpdateId: verifiedBook.lastUpdateId,
    bids: verifiedBook.book.bids.map(level => [level.price, level.quantity]),
    asks: verifiedBook.book.asks.map(level => [level.price, level.quantity]),
  });
  const nextPlan = await c4Plan("AAAUSDT", BASE_MS - 118_000, 38.1, 48.048);
  const nextDecisions = await decisionsFor(tournament, {
    event: 2,
    targetIds: [ledgerId],
    sessionId: verifiedBook.identity.sessionId,
    plan: nextPlan,
    targetIndicators: new Map([[ledgerId, passingIndicators(c3.HYPOTHESIS_TEMPLATES[0])]]),
  });
  const second = tournamentApi.runD5TournamentScan(
    tournament,
    nextDecisions,
    [repeatedSnapshot.verifiedBook],
    (BASE_MS + 2_000) * 1_000 + 1_000,
  );
  const row = second.ledgerResults.find(item => item.ledgerId === ledgerId);
  assert.equal(row.executionStatus, "ABSTAIN", JSON.stringify(row));
  assert.equal(row.reason, "snapshot_already_consumed_by_ledger");
});

test("D5 change in one ledger leaves the other twelve ledger decisions, cash, and lots unchanged", async () => {
  const [policies, tournamentApi, c3, fixture] = await Promise.all([
    policiesPromise,
    tournamentPromise,
    c3Promise,
    makeMarketFixture(),
  ]);
  const { verifiedBook } = await fixture.book();
  const plan = await c4Plan("AAAUSDT", BASE_MS - 119_000, 38.1, 48.048);
  const changedId = policies.D5_LEDGER_IDS[1];
  const template = c3.HYPOTHESIS_TEMPLATES[0];
  const baselineState = tournamentApi.createD5TournamentState().state;
  const changedState = tournamentApi.createD5TournamentState().state;
  const baselineDecisions = await decisionsFor(baselineState, { sessionId: verifiedBook.identity.sessionId });
  const changedDecisions = await decisionsFor(changedState, {
    targetIds: [changedId],
    sessionId: verifiedBook.identity.sessionId,
    plan,
    targetIndicators: new Map([[changedId, passingIndicators(template)]]),
  });
  const baseline = tournamentApi.runD5TournamentScan(
    baselineState, baselineDecisions, [verifiedBook], BASE_MS * 1_000 + 5_000_000,
  );
  const changed = tournamentApi.runD5TournamentScan(
    changedState, changedDecisions, [verifiedBook], BASE_MS * 1_000 + 5_000_000,
  );
  for (const ledgerId of policies.D5_LEDGER_IDS.filter(id => id !== changedId)) {
    assert.deepEqual(
      baseline.ledgerResults.find(row => row.ledgerId === ledgerId),
      changed.ledgerResults.find(row => row.ledgerId === ledgerId),
      ledgerId,
    );
  }
});

test("D5 verified D2 book proof alone cannot authenticate caller-supplied technical indicator values", async () => {
  const [policies, tournamentApi, c3, fixture] = await Promise.all([
    policiesPromise,
    tournamentPromise,
    c3Promise,
    makeMarketFixture(),
  ]);
  const { sourceProof } = await fixture.book();
  const tournament = tournamentApi.createD5TournamentState().state;
  const ledgerId = policies.D5_LEDGER_IDS[1];
  const template = c3.HYPOTHESIS_TEMPLATES[0];
  const context = {
    ...contextFor(ledgerId, { indicators: failingIndicators(template) }),
    synthetic: false,
    sourceProof,
  };
  const decision = policies.decide(
    policies.getD5FrozenPolicy(ledgerId),
    context,
    tournament.ledgers[ledgerId],
  );
  assert.equal(decision.status, "UNKNOWN");
  assert.equal(decision.wouldBuy, "UNKNOWN");
  assert.equal(decision.reason, "independent_c1_derivation_unavailable");
});

test("D5 fundamental freshness enforces the four pilot age limits and rejects future availability", async () => {
  const api = await fundamentalsPromise;
  const decision = BASE_MS + 10_000_000;
  for (const [kind, maxAge] of Object.entries(api.D5_FUNDAMENTAL_MAX_AGE_MS)) {
    assert.equal(api.validateD5FundamentalFreshness(kind, decision - maxAge, decision - maxAge, decision).status, "OK", kind);
    assert.equal(api.validateD5FundamentalFreshness(kind, decision - maxAge - 1, decision - maxAge - 1, decision).status, "UNKNOWN", kind);
    assert.equal(api.validateD5FundamentalFreshness(kind, decision + 1, decision + 2, decision).status, "UNKNOWN", kind);
  }
});

test("D5 fundamental facts require source-bound records, exact asset/network/contract and a non-reversed USD/USDT rate", async () => {
  const [api, fixture] = await Promise.all([fundamentalsPromise, makeMarketFixture()]);
  const { sourceProof, receivedMs } = await fixture.book();
  const eventTimeMs = receivedMs - 500;
  const rawRecord = { assetId: "asset:AAA", value: 10, currency: "USD" };
  const feature = {
    kind: "daily",
    assetId: "asset:AAA",
    network: "net:1",
    contract: "contract:aaa",
    symbol: "AAAUSDT",
    eventTimeMs,
    availableAtMs: receivedMs,
    validUntilMs: null,
    value: 10,
    unit: "revenue_million",
    currency: "USD",
    sourceId: SOURCE,
    rawHash: sourceProof.rawHash,
    sourceProof,
    rawRecord,
    recordHash: hash(stableJson(rawRecord)),
    symbolMapping: {
      assetId: "asset:AAA",
      network: "net:1",
      contract: "contract:aaa",
      symbol: "AAAUSDT",
      validFromMs: BASE_MS - 1_000_000,
      validUntilMs: null,
    },
  };
  const validIdentity = {
    decisionTimeMs: receivedMs + 1_000,
    expectedAssetId: "asset:AAA",
    expectedNetwork: "net:1",
    expectedContract: "contract:aaa",
    expectedSymbol: "AAAUSDT",
  };
  const unbound = api.validateD5FundamentalFeature(feature, validIdentity);
  assert.equal(unbound.status, "UNKNOWN");
  assert.equal(unbound.code, "fundamental_raw_record_not_bound_by_source_proof");
  assert.equal(api.validateD5FundamentalFeature({
    ...feature,
    verified: true,
    contract: "different-contract",
  }, validIdentity).status, "UNKNOWN");
  assert.equal(api.validateD5FxEvidence({ pair: "USDT/USD", rate: 1 }, receivedMs + 1_000, SOURCE).status, "UNKNOWN");
});

test("D5 C6 always abstains without recomputed evidence; caller success, verified, modified probability and holdout flags cannot promote", async () => {
  const api = await fundamentalsPromise;
  const missing = api.evaluateD5FundamentalContribution({
    success: true,
    verified: true,
    technicalProbabilityOverride: 0.99,
    holdoutUnlocked: true,
  });
  assert.equal(missing.status, "ABSTAIN");
  assert.equal(missing.scientificStatus, "UNKNOWN");
  assert.equal(missing.code, "caller_override_or_claim_rejected");
  assert.equal(missing.c6ContributionUsed, false);
  assert.equal(missing.canTrade, false);
  assert.equal(missing.canPromote, false);
  assert.equal(missing.technicalOnlyMetrics, null);
  assert.equal(missing.technicalFundamentalMetrics, null);
  assert.equal(missing.recomputed.c1LabelTransfer.code, "b4_c1_label_transfer_input_missing");
});

test("D5 tournament never ranks, selects a winner, promotes, trades, or consumes D4 depth across ledger boundaries", async () => {
  const [tournamentApi, policies] = await Promise.all([tournamentPromise, policiesPromise]);
  const state = tournamentApi.createD5TournamentState().state;
  assert.equal(state.ledgerIds.length, 13);
  const invalid = tournamentApi.runD5TournamentScan(state, [], [], BASE_MS * 1_000);
  assert.equal(invalid.status, "UNKNOWN");
  assert.equal(invalid.winner, null);
  assert.equal(invalid.ranking, null);
  assert.equal(invalid.canTrade, false);
  assert.equal(invalid.canPromote, false);
  assert.equal(invalid.realC7Status, "UNKNOWN");
  assert.equal(policies.D5_FIXED_POLICY.initialCapitalUsdt, "1000");
});
