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
    list=>{const d=list[0];d.dataContract.rawSource.sha256=d.dataContract.canonicalData.sha256;},
    list=>{const d=list[0];d.page.dataContract.canonicalData.sha256="0".repeat(64);},
    list=>{const d=list[0];d.dataContract.version="analysis-data-contract-v0";},
    list=>{const d=list[0];delete d.dataContract;},
    list=>{const d=list[1];delete d.dataContract;},
    list=>{const d=list[0];delete d.page.dataContract;},
    list=>{const d=list[0];d.page.evidence.canonicalization="sorted_key_json";},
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

test("AE multi-page D1/B5 fixture transfers all scans, candidates and followups to D2 and rejects tampering",async()=>{
  const data = await sample();
  const {verifyD1Envelope,createD2EvidenceBank} = await import("../server/analysis-d2-bank.mjs");
  const {mergeAnalysisB2ExportPages} = await import("../server/analysis-b2-export.mjs");
  const contract = await import("../server/analysis-data-contract.mjs");
  const fixture = require("./fixtures/b5-e2e.cjs");
  const dataset = fixture.makeDataset();
  const batch = JSON.parse(data.bytes);
  const list = batch.envelopes.map(raw=>JSON.parse(raw));
  assert.ok(list.length>=2);
  const checked = verifyD1Envelope(data.bytes);
  assert.equal(checked.status,"OK",JSON.stringify(checked));
  assert.equal(checked.complete,true);
  assert.equal(checked.done,true);
  assert.equal(checked.bytesText,data.bytes);
  assert.equal(checked.rawHash,hash(data.bytes));
  assert.equal(checked.rows.length,list.length);
  let cursor = null;
  for (const [i,item] of list.entries()) {
    const page = item.page.page;
    assert.equal(page.page,i+1);
    assert.equal(page.cursor,cursor);
    assert.equal(item.pacing.cursor,cursor);
    assert.equal(item.pacing.sequence,i+1);
    assert.equal(item.pacing.previousPageLinked,i?true:null);
    assert.equal(page.done,i===list.length-1);
    assert.ok(page.done ? page.nextCursor===null : typeof page.nextCursor==="string" && page.nextCursor.length>0);
    assert.equal(item.rawBytes.bytes,item.page.rawBytes.bytes);
    assert.equal(item.rawBytes.bytes,JSON.stringify(page));
    assert.equal(item.digest.rawBodySha256,hash(item.rawBytes.bytes));
    assert.equal(item.digest.pageHash,contract.canonicalJsonSha256(page));
    assert.notEqual(item.digest.rawBodySha256,item.digest.pageHash);
    assert.equal(item.page.evidence.rawSha256,item.digest.rawBodySha256);
    assert.equal(item.page.evidence.canonicalPageSha256,item.digest.pageHash);
    assert.equal(item.dataContract.rawSource.sha256,item.digest.rawBodySha256);
    assert.equal(item.dataContract.canonicalData.sha256,item.digest.pageHash);
    assert.equal(item.page.dataContract.rawSource.sha256,item.digest.rawBodySha256);
    assert.equal(item.page.dataContract.canonicalData.sha256,item.digest.pageHash);
    cursor = page.nextCursor;
  }
  assert.equal(cursor,null);
  const merged = mergeAnalysisB2ExportPages(checked.rows.map(row=>row.page));
  assert.equal(merged.analysis_scans.length,dataset.scans.length);
  assert.equal(merged.analysis_candidates.length,dataset.candidates.length);
  assert.equal(merged.analysis_followups.length,dataset.followups.length);
  assert.deepEqual(new Set(merged.analysis_scans.map(row=>row.scan_key)),new Set(dataset.scans.map(row=>row.scan_key)));
  assert.deepEqual(new Set(merged.analysis_candidates.map(row=>row.candidate_id)),new Set(dataset.candidates.map(row=>row.candidate_id)));
  assert.deepEqual(new Set(merged.analysis_followups.map(row=>row.followup_id)),new Set(dataset.followups.map(row=>row.followup_id)));

  const {receipt,trustedSources} = (await source).fixtureReceipt(data.bytes,data.runAt);
  const bank = createD2EvidenceBank({trustedSources,now:()=>data.runAt});
  const ingested = await bank.ingest(data.bytes,receipt);
  assert.equal(ingested.status,"ABSTAIN");
  assert.equal(ingested.code,"synthetic_fixture_only");
  assert.equal(ingested.sourceProof,null);
  assert.equal(ingested.entry.dataContractVersion,"analysis-data-contract-v1");
  assert.equal(ingested.entry.rawHashScope,"d1_wrapped_b5_page_raw_bytes_utf8");
  assert.equal(ingested.entry.canonicalHashScope,"d1_wrapped_b2_page_canonical_json");
  assert.equal(ingested.entry.rawPageHash,checked.rawPageHash);
  assert.equal(ingested.entry.d1PageHash,checked.pageHash);
  assert.equal(ingested.entry.sourceIsSynthetic,true);
  assert.equal(ingested.canTrade,false);
  assert.equal(ingested.canPromote,false);

  const pack = items=>JSON.stringify({version:batch.version,synthetic:true,scope:batch.scope,envelopes:items.map(item=>JSON.stringify(item))});
  const rehash = item=>{
    const page = item.page.page;
    const raw = JSON.stringify(page);
    const rawHash = hash(raw);
    const pageHash = contract.canonicalJsonSha256(page);
    item.rawBytes.bytes = item.page.rawBytes.bytes = raw;
    item.digest.rawBodySha256 = rawHash;
    item.digest.pageHash = pageHash;
    item.dataContract.rawSource.sha256 = rawHash;
    item.dataContract.canonicalData.sha256 = pageHash;
    item.page.evidence.rawSha256 = rawHash;
    item.page.evidence.canonicalPageSha256 = pageHash;
    item.page.dataContract.rawSource.sha256 = rawHash;
    item.page.dataContract.canonicalData.sha256 = pageHash;
    return item;
  };
  const cases = [
    ["missing terminal page",items=>items.slice(0,-1)],
    ["out-of-order pages",items=>[items[1],items[0],...items.slice(2)]],
    ["cursor chain mismatch",items=>{items[1].page.page.cursor="forged";return items.map(rehash);}],
    ["altered cutoff",items=>{items[1].page.page.startedAt+=1;return items.map(rehash);}],
    ["wrong hash scope",items=>{const c=items[0].dataContract;const s=c.rawSource.scope;c.rawSource.scope=c.canonicalData.scope;c.canonicalData.scope=s;return items;}],
    ["synthetic relabel",items=>{items[0].page.page.synthetic=false;return items.map(rehash);}],
  ];
  for (const [label,mutate] of cases) {
    const items = mutate(JSON.parse(JSON.stringify(list)));
    const result = verifyD1Envelope(pack(items));
    assert.equal(result.status,"BLOCKED",label);
    assert.equal(result.complete,undefined,label);
  }
  const nonSynthetic = JSON.parse(data.bytes);
  nonSynthetic.synthetic = false;
  assert.equal(verifyD1Envelope(JSON.stringify(nonSynthetic)).status,"BLOCKED");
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
  assert.equal(JSON.parse(result.stdout).modules,5);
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
  // The contract-marked D1 analysis envelope now verifies its hash against
  // the nested B2 page, but a single analysis page is still not row evidence.
  const direct = verifyD1Envelope(first);
  assert.equal(direct.status,"BLOCKED");
  assert.equal(direct.code,"d1_rows_missing");
  // Unversioned legacy envelopes keep the original whole-body hash path and
  // therefore keep failing with the historical mismatch code.
  const legacy = JSON.parse(first);
  delete legacy.dataContract;
  assert.equal(verifyD1Envelope(JSON.stringify(legacy)).code,"d1_page_hash_mismatch");
  const checked = verifyD1Envelope(bytes);
  assert.equal(checked.synthetic,true);
  assert.equal(checked.dataContractVersion,"analysis-data-contract-v1");
  assert.equal(checked.rows.length,packet.envelopes.length);
  assert.deepEqual(checked.rows,packet.envelopes.map(raw=>JSON.parse(raw).page));
  assert.equal(checked.rows.some(row=>row.view==="fills"),false);
  // Legacy fixture batches without any contract fields remain readable.
  const legacyPacket = JSON.parse(bytes);
  legacyPacket.envelopes = legacyPacket.envelopes.map(raw=>{
    const item = JSON.parse(raw);
    delete item.dataContract;
    delete item.digest.canonicalization;
    delete item.digest.dataContractVersion;
    delete item.digest.hashScope;
    delete item.evidence.canonicalization;
    delete item.evidence.dataContractVersion;
    delete item.evidence.hashScope;
    delete item.page.dataContract;
    delete item.page.evidence.canonicalization;
    delete item.page.evidence.dataContractVersion;
    return JSON.stringify(item);
  });
  const legacyChecked = verifyD1Envelope(JSON.stringify(legacyPacket));
  assert.equal(legacyChecked.status,"OK",JSON.stringify(legacyChecked));
  assert.equal(legacyChecked.dataContractVersion,null);
  assert.equal(legacyChecked.rows.length,legacyPacket.envelopes.length);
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
    ["server/analysis-b2-export.mjs","server/analysis-b5-export-route.mjs","server/analysis-d1-readonly.mjs",
     "server/analysis-data-contract.mjs"]);
  for (const row of rows) {
    assert.equal(row.sha256,hash(readFileSync(row.path)));
    if (row.workerGraph) assert.deepEqual(row.nodeBuiltins,[]);
  }
  for (const key of ["d3-runtime","d3-store","e3-health","b5-forward-recorder"])
    assert.ok(rows.find(r=>r.path==="server/analysis-"+key+".mjs").nodeBuiltins.includes("node:sqlite"));
});
