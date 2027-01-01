const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {spawnSync} = require("node:child_process");
const {DatabaseSync} = require("node:sqlite");
const {hash,paperSnapshot,fastSnapshot} = require("./fixtures/akelma-parity.cjs");
const preview = import("../integration/akelma/preview.mjs");
const worker = import("../integration/akelma/worker.mjs");
const research = import("../integration/akelma/research.mjs");
const source = import("../integration/akelma/export-fixture.mjs");
let exported;
async function sample() {
  exported ??= (await source).collectFixture(10);
  return exported;
}

test("AE default off, no SQLite side effects and no enabling flags", async t=>{
  const {run,safety} = await preview;
  const {default:app} = await worker;
  const fs = require("node:fs");
  const temporary = t.mock.method(fs,"mkdtempSync",()=>{throw Error("unexpected write");});
  const fetch = t.mock.method(globalThis,"fetch",()=>{throw Error("network");});
  assert.equal((await run()).summary.status,"DISABLED");
  for (const flags of [["--live"],["--fixture","--trade"],["--fixture","--path"],["--enable"],["--testnet"],["--learn"],{},null]) {
    const out = await run(flags);
    assert.deepEqual(out,{summary:{...safety,status:"BLOCKED"}});
  }
  const response = await app.fetch(new Request("https://fixture.invalid/analysis"),new Proxy({},{
    get(){throw Error("binding touched");}
  }));
  assert.equal(response.status,404);
  assert.equal((await response.json()).canTrade,false);
  assert.equal(temporary.mock.callCount()+fetch.mock.callCount(),0);
  assert.equal(app.scheduled,undefined);
  assert.equal(safety.liveLearning,false);
  assert.equal(safety.canPromote,false);
  assert.equal(safety.realC7Status,"UNKNOWN/ABSTAIN");
});

test("AE CLI rejects switches and env overrides with exits 0/2",()=>{
  for (const [args,exit] of [[[],0],[["--fixture","--cron"],2],[["--enable"],2]]) {
    const r = spawnSync(process.execPath,["integration/akelma/preview.mjs",...args],
      {encoding:"utf8",env:{AKELMA_ENABLED:"true",AKELMA_TRADE:"true",AKELMA_LIVE_LEARNING:"1"}});
    assert.equal(r.status,exit);
    const body = JSON.parse(r.stdout);
    assert.equal(body.enabled,false);
    assert.equal(body.canTrade,false);
    assert.equal(body.scheduler,false);
    assert.equal(body.preview,undefined);
  }
});

test("AE owner proof, method, scope, limit and cursor fail before SELECT",async()=>{
  const {fixtureWorker} = await worker;
  const {fixtureRequest} = await source;
  const owner = {verified:true,owner:true,userId:"fixture-owner"};
  let reads = 0;
  const open = proof=>fixtureWorker({authenticate:()=>proof,select(){reads++;throw Error();},now:()=>1});
  for (const proof of [null,true,{...owner,claimed:true},{...owner,fromClient:true},
    {...owner,userId:"other"},{...owner,owner:false},{...owner,verified:false},{...owner,authenticated:false},{...owner,anonymous:true}]) {
    const req = fixtureRequest();
    req.headers.set("role","owner");
    req.headers.set("oai-authenticated-user-id","fixture-owner");
    assert.equal((await open(proof).fetch(req)).status,403);
  }
  const url = fixtureRequest().url;
  const local = open(owner);
  for (const method of ["POST","PUT","DELETE","PATCH","HEAD"])
    assert.equal((await local.fetch(new Request(url,{method}))).status,405);
  for (const bad of [url+"&view=fills",url.replace("exp-b5-e2e","other"),url.replace("analysis?","order?"),
    url.replace("view=analysis","view=orders"),fixtureRequest("skip").url,fixtureRequest(null,101).url])
    assert.equal((await local.fetch(new Request(bad))).status,400);
  assert.equal(reads,0);
});

test("AE D1 wraps original B5 pages, zero writes, cutoff and raw hashes verified",async()=>{
  const data = await sample();
  assert.ok(data.snapshots>1 && data.reads>0);
  assert.equal(data.writes,0);
  assert.equal(data.trusted,"OK");
  assert.equal(data.audit,"OK");
  assert.equal(data.transfer,"ABSTAIN");
  assert.ok(data.transferIssues.includes("score_definition_missing"));
});

test("AE missing, reordered, replayed, foreign, future, empty, rehashed or malformed pages cannot pass",async()=>{
  const {verifyD1Envelope,stableStringify} = await import("../server/analysis-d2-bank.mjs");
  const {bytes} = await sample();
  for (const edit of [
    list=>list.pop(),list=>list.reverse(),list=>list.splice(1,0,list[0]),list=>list.splice(1,1),
    list=>list[0].pacing.cursor="x",list=>list[1].watermark++,list=>list[0].scope.experimentId="changed",
    list=>list[1].acquisition.acquiredAt++,list=>list[0].evidence.exactSnapshot=true,
    list=>list[0].page.page.synthetic=false,list=>list[0].page.page.analysis_scans=[],
    list=>list[0].rawBytes.bytes+=" ",list=>list[0].digest.pageHash="0".repeat(64),
    list=>{const d=list[0];d.page.page.analysis_scans[0].scan_time=d.watermark+1;
      const raw = JSON.stringify(d.page.page);
      d.rawBytes.bytes=d.page.rawBytes.bytes=raw;
      d.digest.rawBodySha256=d.page.evidence.rawSha256=hash(raw);
      d.digest.pageHash=d.page.evidence.canonicalPageSha256=hash(stableStringify(d.page.page));}
  ]) {
    const batch = JSON.parse(bytes);
    const list = batch.envelopes.map(raw=>JSON.parse(raw));
    edit(list);
    batch.envelopes = list.map(x=>JSON.stringify(x));
    assert.equal(verifyD1Envelope(JSON.stringify(batch)).status,"BLOCKED");
  }
  assert.equal(verifyD1Envelope("{").status,"BLOCKED");
});

test("AE D2 missing, changed and misregistered receipts cannot create a proof",async()=>{
  const {createD2EvidenceBank} = await import("../server/analysis-d2-bank.mjs");
  const {bytes,runAt} = await sample();
  const {receipt,trustedSources} = (await source).fixtureReceipt(bytes,runAt);
  const bank = ()=>createD2EvidenceBank({trustedSources,now:()=>runAt});
  for (const invalid of [null,{}, {...receipt,sourceSeq:5},{...receipt,receivedAt:receipt.sentAt}])
    assert.equal((await bank().ingest(bytes,invalid)).status,"BLOCKED");
  trustedSources[receipt.sourceId].synthetic = false;
  assert.equal((await bank().ingest(bytes,receipt)).code,"fixture_source_required");
  trustedSources[receipt.sourceId].synthetic = true;
  const store = bank();
  const signed = await store.ingest(bytes,receipt);
  assert.equal(signed.status,"ABSTAIN");
  assert.equal(signed.sourceProof,null);
  assert.equal((await store.ingest(bytes,receipt)).duplicate,true);
});

test("AE 50 USDT fee inclusive, position 20/21, 1M volume and missing fee",async()=>{
  const {researchGate} = await research;
  const symbol = "AAAUSDT";
  const metadata = {symbol,status:"TRADING",volumeStatus:"known",volume24hUsdt:"1000000",
    lotSize:"0.001",tickSize:"0.01",minNotional:"5",quoteVersion:"test",validFromUs:1,validUntilUs:null};
  const openPositions = Array.from({length:19},(_,i)=>({symbol:"P"+i+"USDT"}));
  const input = {metadata,symbol,nowUs:100,openPositions,quantity:"1",price:"49.95",feeUsdt:"0.05"};
  const allowed = researchGate(input);
  assert.equal(allowed.newBuyEligible,true);
  assert.equal(allowed.feeInclusiveCostUsdt,"50");
  assert.equal(allowed.canTrade,false);
  for (const changes of [{price:"49.96"},{price:"50"},{feeUsdt:undefined},{feeUsdt:"-1"},
    {openPositions:[...openPositions,{symbol:"ZUSDT"}]}, {openPositions:null}, {metadata:{...metadata,volume24hUsdt:"999999"}},
    {metadata:{...metadata,volume24hUsdt:null}},{metadata:{...metadata,symbol:"BBBUSD"}}, {nowUs:0}])
    assert.equal(researchGate({...input,...changes}).newBuyEligible,false);
});

test("AE monotonic depth reservations survive reopen, isolate ledgers and roll back a batch",async t=>{
  const {disposableDepth} = await research;
  const store = disposableDepth();
  t.after(()=>store.close());
  const row = {ledger:"champion",market:"spot",symbol:"AAAUSDT",id:7};
  assert.ok(store.reserve([row,{...row,ledger:"dca"}]));
  store.reopen();
  assert.equal(store.reserve([row]),false);
  assert.equal(store.reserve([{...row,id:6}]),false);
  assert.equal(store.reserve([{...row,id:8},{...row,ledger:"dca"}]),false);
  assert.equal(store.reserve([{...row,id:8}]),true);
  assert.equal(store.reserve([{...row,ledger:"foreign"}]),false);
});

test("AE 13 ledgers retain cash without verified depth, D6 locks holdout, E1/E2 remain isolated",async()=>{
  const result = (await research).researchFixture();
  assert.equal(result.reconciliation,"UNKNOWN");
  assert.equal(result.tournament.ledgers,13);
  assert.equal(result.tournament.consumed,0);
  assert.equal(result.tournament.winner,null);
  assert.equal(result.tournament.book,"UNKNOWN");
  assert.deepEqual(result.validation.holdout,{locked:true,read:false,reset:false});
  assert.equal(result.validation.status,"ABSTAIN");
  assert.equal(result.e1,"local-fake");
  assert.equal(result.e2,"OK");
  assert.equal(result.marginAudit,"OK");
  assert.equal(result.spotConnected,false);
});

test("AE temporary schema dry-run and rollback preserve the previous tables and row",()=>{
  const db = new DatabaseSync(":memory:");
  try {
    for (const p of ["0000_paper","0001_testnet_auto"]) db.exec(readFileSync("drizzle/"+p+".sql","utf8"));
    db.exec("INSERT INTO white_paper VALUES ('fixture',1,'{}',0)");
    const state = ()=>JSON.stringify([db.prepare("SELECT * FROM sqlite_master ORDER BY name").all(),
      db.prepare("SELECT * FROM white_paper").all()]);
    const before = state();
    db.exec("BEGIN IMMEDIATE");
    db.exec(readFileSync("server/analysis-journal-d1-schema-draft.sql","utf8"));
    assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name LIKE 'analysis_%'").get().n,3);
    db.exec("ROLLBACK");
    assert.equal(state(),before);
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
  } finally { db.close(); }
});

test("AE pinned E3 build and VM Worker graph have no SQLite or new route in the existing engine",()=>{
  const artifact = readFileSync("dist/server/index.js");
  assert.equal(hash(artifact),"535286320521d7c642f0cb34713416467e53675e58c12348243ad159fcb022cb");
  const result = spawnSync(process.execPath,["--experimental-vm-modules","integration/akelma/check-worker.mjs"],{encoding:"utf8"});
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).modules,4);
});

test("AE preserves E3 hourly decisions, fees, history, risk, cron, routes, DB writes and fast shadow before/after preview",async t=>{
  const {run} = await preview;
  const before = await paperSnapshot(), fast = await fastSnapshot();
  assert.equal(hash(JSON.stringify(before)),"91e11eb6b1f2c1dc8d5bcb061b513d6c929fb5ba28f5de91f04e464c5090b4a2");
  assert.equal(fast,"8e95d894583fe01800bebd9654584630f41896a55f8217c364b9d1a95ec245b2");
  const network = t.mock.method(globalThis,"fetch",()=>{throw Error("network");});
  const timer = t.mock.method(globalThis,"setInterval",()=>{throw Error("timer");});
  const {summary,html} = await run(["--fixture"]);
  assert.equal(network.mock.callCount()+timer.mock.callCount(),0);
  assert.equal(summary.status,"FIXTURE_ONLY");
  assert.equal(summary.canPromote,false);
  assert.equal(summary.canTrade,false);
  assert.equal(summary.d3,"ABSTAIN");
  assert.equal(summary.cycle.replay,true);
  assert.deepEqual(summary.recorder,{predictions:1,scores:1,early:"ABSTAIN",reopens:2,synthetic:true});
  assert.deepEqual(summary.dr,{backup:"OK",verify:"OK",restores:2,corrupt:"BLOCKED"});
  assert.equal(summary.health,"UNKNOWN");
  assert.match(html,/Sentetik veri/);
  assert.doesNotMatch(html,/<(button|input|script|form|iframe|object)\b|https?:\/\/|fixture-owner|BEGIN PUBLIC KEY/i);
  assert.deepEqual(await paperSnapshot(),before);
  assert.equal(await fastSnapshot(),fast);
});

test("AE direct legacy D1 analysis page stays untrusted and does not become a filled order",async()=>{
  const {bytes} = await sample();
  const {verifyD1Envelope} = await import("../server/analysis-d2-bank.mjs");
  const packet = JSON.parse(bytes);
  const first = packet.envelopes[0];
  assert.equal(verifyD1Envelope(first).code,"d1_page_hash_mismatch");
  const checked = verifyD1Envelope(bytes);
  assert.equal(checked.synthetic,true);
  assert.equal(checked.rows.length,packet.envelopes.length);
  assert.deepEqual(checked.rows,packet.envelopes.map(raw=>JSON.parse(raw).page));
  assert.equal(checked.rows.some(row=>row.view==="fills"),false);
});

test("AE HTML responsive contract (static only) covers 360, 390, 768 and 1280", async()=>{
  const e3 = await import("../server/analysis-e3-health.mjs");
  const html = e3.renderE3HealthHtml(await e3.buildE3HealthReport({}));
  assert.match(html,/name="viewport" content="width=device-width/);
  assert.match(html,/overflow-wrap: anywhere/);
  assert.match(html,/default-src 'none'/);
  assert.match(html,/\.grid \{ display: grid; grid-template-columns: 1fr;/);
  for (const [width,columns] of [[360,1],[390,1],[768,2],[1280,3]]) {
    const layout = e3.measureE3HealthLayout(width);
    assert.equal(layout.columns,columns);
    if (columns>1) assert.ok(html.split("@media (min-width: "+width+"px)")[1].split("@media")[0]
      .includes("repeat("+columns+", minmax(0, 1fr))"));
    const inner = width-2*layout.paddingPx-2*(columns===1?13:columns===2?17:21);
    assert.ok((inner-(columns-1)*layout.gapPx)/columns>=300);
  }
});

test("AE entrypoint inventory pins the Worker boundary and keeps data stores outside it",async()=>{
  const rows = await (await import("../integration/akelma/inventory.mjs")).inventory();
  assert.deepEqual(rows.filter(r=>r.workerGraph).map(r=>r.path),
    ["server/analysis-b2-export.mjs","server/analysis-b5-export-route.mjs","server/analysis-d1-readonly.mjs"]);
  for (const row of rows) {
    assert.equal(row.sha256,hash(readFileSync(row.path)));
    if (row.workerGraph) assert.deepEqual(row.nodeBuiltins,[]);
  }
  for (const key of ["d3-runtime","d3-store","e3-health","b5-forward-recorder"])
    assert.ok(rows.find(r=>r.path==="server/analysis-"+key+".mjs").nodeBuiltins.includes("node:sqlite"));
});
