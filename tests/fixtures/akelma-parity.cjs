// Runs only against local JS and SQLite. No live hostname, credentials or scheduler.
const fs = require("node:fs");
const {createHash} = require("node:crypto");
const {DatabaseSync} = require("node:sqlite");
const {pathToFileURL} = require("node:url");
const path = require("node:path");
const assert = require("node:assert/strict");
const hash = value => createHash("sha256").update(value).digest("hex");
const load = p => import(pathToFileURL(path.resolve(p)));
async function paperSnapshot() {
  const {default:app} = await load("dist/server/index.js");
  const scan = JSON.parse(fs.readFileSync("tests/fixtures/spot-sample.json"));
  const n = scan.markets.length;
  Object.assign(scan,{universe:n,eligible:n,complete:true,multiFrame:true,excluded:{}});
  const {bid,ask,rows} = scan.markets.find(m=>m.symbol==="BTCUSDT");
  const context = rows.map(b=>[...b.slice(0,6),b[0]+3599999,b[6],0,0,0,0]);
  const cloud = {context,rows:context.slice(-72),book:{bid,ask,at:scan.quotedAt}};
  const db = new DatabaseSync(":memory:");
  const original = {now:Date.now,fetch:global.fetch};
  const transcript = [];
  let writes = 0, outbound = 0;
  try {
    Date.now = () => scan.quotedAt+1000;
    global.fetch = async () => {outbound++;throw Error("no_external_requests");};
    const migrations = fs.readdirSync("drizzle").filter(f=>f.endsWith(".sql")).sort();
    for (const file of migrations) db.exec(fs.readFileSync("drizzle/"+file,"utf8"));
    const {db:DB,stats} = require("./fake-d1.cjs").createFakeD1(db);
    async function request(route,body,expected=200) {
      const req = new Request("https://preview.invalid"+route,body ? {method:"POST",
        headers:{"Content-Type":"application/json","X-WA-Action":"1"},body:JSON.stringify(body)} : {});
      const res = await app.fetch(req,{DB,PREVIEW:true});
      assert.equal(res.status,expected,route);
      const content = await res.text();
      transcript.push([route,res.status,[...res.headers],hash(content)]);
      return res.headers.get("content-type")?.includes("json") ? JSON.parse(content) : null;
    }
    await request("/");
    await request("/api/health");
    const first = await request("/api/cron",cloud);
    const tick = await request("/api/cloud/tick",cloud);
    assert.equal(first.revision,tick.revision);
    const state = await request("/api/paper/auto/tick",{scan});
    const repeat = await request("/api/paper/auto/tick",{scan});
    assert.equal(state.revision,repeat.revision);
    assert.ok(state.buys>0 && state.orders.length && state.decisions.length && state.history.length);
    assert.ok(state.positions.every(p=>p.plan.stop<p.basis && p.plan.target>p.basis));
    const journal = await request("/api/journal");
    const portfolio = await request("/api/paper/auto?snapshot=1");
    const feed = await request("/api/testnet/auto/feed");
    assert.equal(feed.activity.recordedOrders,0);
    assert.equal(outbound,0);
    writes = stats.mutations.length;
    const saved = db.prepare("SELECT * FROM white_paper ORDER BY workspace").all();
    return {routes:hash(JSON.stringify(transcript)), balances:hash(JSON.stringify([state.cash,state.fees,state.realized])),
      positions:hash(JSON.stringify(portfolio.positions)), risk:hash(JSON.stringify([state.activeLimits,state.session,state.positions.map(p=>p.plan)])),
      decisions:hash(JSON.stringify(state.decisions)), history:hash(JSON.stringify([state.history,journal])),
      orders:hash(JSON.stringify(state.orders)), durable:hash(JSON.stringify(saved)), writes,outbound,
      largestCostWithFee:Math.max(...state.orders.filter(o=>o.side==="BUY").map(o=>o.cost+o.fee))};
  } finally { db.close(); global.fetch=original.fetch; Date.now=original.now; }
}
async function fastSnapshot() {
  const {evaluateFastPaperExitShadow:step} = await load("server/paper-fast-exit-shadow.mjs");
  const Quant = require(path.resolve("web/quant.js"));
  const now = Date.UTC(2026,11,27,8,30), time = now-3600000;
  const symbol = "BTCUSDT", id = "buy-stop-1";
  const state = {cash:80,positions:{[symbol]:{amount:0.2,basis:100,atr:1,protect:Quant.plan(100,1,Quant.defaults)}},
    journal:{version:1,open:{[symbol]:{symbol,id,time,qty:0.2,remaining:0.2,cost:20,entryPrice:100,exits:[]}},closed:[],unmatched:[]},
    orders:[{id,symbol,side:"BUY",status:"closed",amount:0.2,filled:0.2,price:100,fee:0,executedAt:time,time}]};
  const input = JSON.stringify(state);
  const quote = {[symbol]:{symbol,bid:97,ask:97,bidQty:5,requestedAt:now-50,receivedAt:now,quotedAt:now,
    mode:"live",source:"binance-public-bookTicker"}};
  const out = step(state,quote,null,{now,policy:Quant.defaults});
  const retry = step(state,quote,out.shadowState,{now,policy:Quant.defaults});
  assert.equal(out.triggered.length,1);
  assert.equal(out.triggered[0].isRealExecution,false);
  assert.equal(retry.triggered.length,0);
  assert.equal(JSON.stringify(state),input);
  return hash(JSON.stringify([out,retry,state]));
}
module.exports = {paperSnapshot,fastSnapshot,hash};
