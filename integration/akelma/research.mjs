import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateMarketRegime } from "../../server/analysis-c2-market-regime.mjs";
import { evaluateC6_1TokenFundamentals } from "../../server/analysis-c6-1-token-fundamentals.mjs";
import { reconcile } from "../../server/analysis-d1-ledger.mjs";
import { evaluateNewBuy } from "../../server/analysis-d2-bank.mjs";
import { createVerifiedBookAtArrival, isVerifiedD4Book, selectFirstEligibleBook } from "../../server/analysis-d4-execution.mjs";
import { D4_FIXED_POLICY } from "../../server/analysis-d4-lots.mjs";
import { reconcileD4Risk } from "../../server/analysis-d4-risk.mjs";
import { decide, D5_LEDGER_IDS, getD5FrozenPolicy, getD5LedgerLotState }
  from "../../server/analysis-d5-policies.mjs";
import { createD5TournamentState, runD5TournamentScan } from "../../server/analysis-d5-tournament.mjs";
import { createD6Manifest, evaluateD6Validation } from "../../server/analysis-d6-validation.mjs";
import { createLocalFakeTransport, dispatchLocalDemoRequest, E1_DEMO_CONTRACT }
  from "../../server/analysis-e1-demo-contract.mjs";
import { createVirtualMarginState, stepVirtualMargin, auditVirtualMarginLedger }
  from "../../server/analysis-e2-futures-paper.mjs";
import demo from "../../tests/fixtures/analysis-e1-demo.json" with {type:"json"};
import margin from "../../tests/fixtures/analysis-e2-public.json" with {type:"json"};

// A second boundary outside D5. Reserve before simulation, even if it fails.
// A restart cannot hydrate D5's in-memory identities, so an old session never
// resumes trading. Only the monotonic consumption guard is restartable.
export function disposableDepth() {
  const root = mkdtempSync(join(tmpdir(),"akelma-depth-"));
  const file = join(root,"attempts.sqlite");
  function open() {
    const db = new DatabaseSync(file);
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS depth(ledger TEXT,market TEXT,symbol TEXT,last_id INTEGER NOT NULL,
        PRIMARY KEY(ledger,market,symbol)) STRICT`);
    return db;
  }
  let db = open();
  return Object.freeze({
    reserve(items) {
      if (!items.length) return true;
      db.exec("BEGIN IMMEDIATE");
      try {
        const write = db.prepare(`INSERT INTO depth VALUES(?,?,?,?)
          ON CONFLICT(ledger,market,symbol) DO UPDATE SET last_id=excluded.last_id
          WHERE excluded.last_id>depth.last_id`);
        for (const {ledger,market,symbol,id} of items) {
          if (!D5_LEDGER_IDS.includes(ledger) || !/^[A-Za-z0-9_-]+$/.test(market ?? "") ||
              !/^[A-Z0-9]+USDT$/.test(symbol ?? "") || !Number.isSafeInteger(id) || id < 1 ||
              write.run(ledger,market,symbol,id).changes !== 1) {
            db.exec("ROLLBACK");
            return false;
          }
        }
        db.exec("COMMIT");
        return true;
      } catch (err) { db.exec("ROLLBACK"); throw err; }
    },
    reopen() { db.close(); db = open(); },
    close() { try { db.close(); } finally { rmSync(root,{recursive:true,force:true}); } }
  });
}

// No caller-provided portfolio, external instructions, or exchange access.
export function researchGate(input = {}) {
  if (!input?.metadata || typeof input.feeUsdt !== "string" || !/^\d+(\.\d+)?$/.test(input.feeUsdt) ||
      !Number.isSafeInteger(input.nowUs) || !Array.isArray(input.openPositions) ||
      !/^[A-Z0-9]+USDT$/.test(input.symbol ?? "") || input.symbol !== input.metadata.symbol ||
      input.openPositions.some(p=>!p?.symbol) || input.openPositions.length > D4_FIXED_POLICY.maxPositions)
    return {status:"UNKNOWN",newBuyEligible:false,canTrade:false,canPromote:false};
  const gate = evaluateNewBuy(input);
  return {...gate,canPromote:false};
}

function feeCheck() {
  const symbol = "AAAUSDT";
  const input = {symbol, nowUs:1000, quantity:"1",price:"49.95",feeUsdt:"0.05",openPositions:[],
    metadata:{symbol,volumeStatus:"known",volume24hUsdt:"1000000",status:"TRADING",
      lotSize:"0.001",tickSize:"0.01",minNotional:"5",quoteVersion:"fixture",validFromUs:1,validUntilUs:null}};
  const atCap = researchGate(input);
  const overCap = researchGate({...input,price:"49.96"});
  if (!atCap.newBuyEligible || overCap.newBuyEligible || D4_FIXED_POLICY.initialCapitalUsdt !== "1000" ||
      D4_FIXED_POLICY.maxBuyCostUsdt !== "50" || D4_FIXED_POLICY.maxPositions !== 20 ||
      D4_FIXED_POLICY.minVolume24hUsdt !== "1000000") throw Error("risk_profile");
  return {atCap:atCap.feeInclusiveCostUsdt, overCap:overCap.code, canTrade:false};

}

function scanWithoutDepth() {
  const tournament = createD5TournamentState().state;
  const scanTime = Date.UTC(2026,0,4), decisionTimeMs = scanTime+30000;
  const K = {experimentId:"fixture-tournament", scanTime, symbol:"AAAUSDT"};
  const context = {...K,K,decisionTimeMs,synthetic:true,marketId:"fixture",sessionId:"one",
    indicators:{},marketRules:{lotSize:"0.001"}};
  const decisions = D5_LEDGER_IDS.map(id=>decide(getD5FrozenPolicy(id),context,tournament.ledgers[id]));
  const lots = D5_LEDGER_IDS.map(id=>getD5LedgerLotState(tournament.ledgers[id]));
  if (new Set(lots).size !== 13) throw Error("ledger_isolation");
  const risk = lots.map(lotState=>reconcileD4Risk({lotState}).status);
  const nowUs = decisionTimeMs*1000;
  const book = createVerifiedBookAtArrival({nowUs});
  const books = isVerifiedD4Book(book) ? [book] : [];
  const depth = disposableDepth();
  try {
    const reservations = [];
    for (const d of decisions) {
      if (!d.intent) continue;
      const chosen = selectFirstEligibleBook(books,d.intent,nowUs);
      if (isVerifiedD4Book(chosen)) reservations.push({ledger:d.ledgerId,market:chosen.identity.marketId,
        symbol:chosen.identity.symbol,id:chosen.lastUpdateId});
    }
    if (!depth.reserve(reservations)) throw Error("depth_reused");
    const report = runD5TournamentScan(tournament,decisions,books,nowUs);
    if (report !== runD5TournamentScan(tournament,decisions,books,nowUs) ||
        report.ledgerResults?.length !== 13 || report.winner !== null || report.ranking !== null ||
        report.ledgerResults.some(r=>r.consumedDepth.length || Number(r.freeCashUsdtExact)!==1000 || r.openPositionCount))
      throw Error("unexpected_synthetic_fill");
    return {ledgers:report.ledgerResults.length,book:book.status, risk:[...new Set(risk)],
      status:report.status,winner:report.winner, consumed:reservations.length};
  } finally { depth.close(); }
}

function holdoutFixture() {
  const h = 3600000, start = Date.UTC(2025,0,1), purge = 24*h+300000;
  const validationStartAt = start+24*h+purge, validationEndAt = validationStartAt+30*25*h;
  const independentTestStartAt = validationEndAt+purge, independentTestEndAt = independentTestStartAt+25*h;
  const holdoutStartAt = independentTestEndAt+purge;
  const boundaries = {discoveryStartAt:start,discoveryEndAt:start+24*h,validationStartAt,validationEndAt,
    independentTestStartAt,independentTestEndAt,holdoutStartAt,holdoutEndAt:holdoutStartAt+25*h};
  const decisionTime = validationStartAt+h, scanTime = decisionTime-120000, endAt = decisionTime+4*h;
  const d6 = evaluateD6Validation({boundaries,manifest:createD6Manifest(boundaries,start-h),
    cutoff:validationEndAt,fixtureOnly:true,synthetic:true,netSellableBlockCount:30,
    events:[{eventId:"validation-1",K:{experimentId:"validation-fixture",scanTime,symbol:"AAAUSDT"},
      scanTime,decisionTime,endAt,availableAt:decisionTime-10000,labelAvailableAt:endAt+1000,split:"validation"}]});
  if (d6.status !== "ABSTAIN" || !d6.holdout?.locked || d6.holdout.read !== false ||
      d6.holdout.reset !== false || d6.calls?.c7_3 !== 1) throw Error("holdout_contract");
  return {status:d6.status,holdout:d6.holdout,calls:d6.calls};
}

function isolatedContracts() {
  if (!demo.synthetic || demo.network !== "NONE" || demo.containsCredentials || E1_DEMO_CONTRACT.adapterEnabled)
    throw Error("demo_not_fake");
  const transport = createLocalFakeTransport(demo);
  const time = dispatchLocalDemoRequest({target:E1_DEMO_CONTRACT.targetOrigin,accountId:E1_DEMO_CONTRACT.defaultAccountId,
    method:"GET",path:"/api/v3/time",params:{},context:{localTimeMs:1800000000000,serverTimeMs:1800000000000},
    scenarioId:"fake-time"},transport);
  if (!time.ok || transport.requestCount !== 1) throw Error("fake_contract");
  const base = {symbol:margin.symbol,evidence:"synthetic_fixture",accessTimeMs:margin.baseTimeMs};
  const a = stepVirtualMargin(createVirtualMarginState(),
    {...base,type:"MARKET",eventId:"fixture-market",seq:1,market:margin.initialMarket},margin.rules);
  const b = stepVirtualMargin(a.state,{...base,type:"OPEN",eventId:"fixture-open",seq:2,marketSeq:1,
    marginMode:"ISOLATED",autoAddMargin:false,direction:"LONG",leverage:1,volume24hUsdtExact:"5000000",
    volume24hUnit:"USDT/24h",fill:{fillId:"fixture-fill",quantityExact:"0.004",priceExact:"10001"}},margin.rules);
  const audit = auditVirtualMarginLedger(b.state);
  if (b.status !== "OK" || audit.status !== "OK" || b.state.spotProfile.connected !== false || b.state.ledger.spotTransfersUsdtExact !== "0" ||
      b.state.ledger.externalCapitalUsdtExact !== "0") throw Error("margin_not_isolated");
  return {e1:transport.kind,e2:b.status,marginAudit:audit.status,spotConnected:false};
}

export function researchFixture() {
  return {cost:feeCheck(), reconciliation:reconcile({}).status,marketRegime:evaluateMarketRegime({}).status,
    fundamentals:evaluateC6_1TokenFundamentals({}).status, tournament:scanWithoutDepth(),
    validation:holdoutFixture(), ...isolatedContracts()};
}
