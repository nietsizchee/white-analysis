"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const {DatabaseSync}=require("node:sqlite");
const {randomBytes}=require("node:crypto");
const {pathToFileURL}=require("node:url");
const path=require("node:path");
const Quant=require("../web/quant");
const SpotRules=require("../web/filters");
const Risk=require("../web/risk");
const archive=require("../web/spot-history");
const sample=require("./fixtures/spot-sample");
const H=3600000;
const btc=archive.rows.BTCUSDT;
const testModule=import(pathToFileURL(path.resolve("scripts/build.mjs"))).then(()=>import(pathToFileURL(path.resolve("dist/server/index.js"))));
async function runtime(t){
  const {default:app}=await testModule;
  const db=new DatabaseSync(":memory:");
  for(const file of ["0000_paper","0001_testnet_auto"])db.exec(fs.readFileSync("drizzle/"+file+".sql","utf8"));
  const DB={prepare(sql){
    const statement=db.prepare(sql);
    return {bind(...args){return {first:async()=>statement.get(...args)??null,run:async()=>({meta:statement.run(...args)})};}};
  }};
  const env={DB,PREVIEW:true,WHITE_TESTNET_VAULT_KEY:randomBytes(32).toString("base64")};
  t.mock.method(Date,"now",()=>sample.quotedAt+1000);
  t.after(()=>db.close());
  const call=async(route,body,code=200,options={})=>{
    const headers={"X-WA-Action":"1","Content-Type":"application/json",...options};
    const result=await app.fetch(new Request("https://unit.invalid/api/"+route,body?{headers,method:"POST",body:JSON.stringify(body)}:{headers}),env);
    const value=await result.json();assert.equal(result.status,code,value.error);return value;
  };
  return {call,db,env};
}
function captured(){
  // Real hourly and five-minute Binance records. Limit the test universe to this recorded subset.
  const scan=structuredClone(sample),n=scan.markets.length;
  Object.assign(scan,{universe:n,eligible:n,complete:true,multiFrame:true,excluded:{}});
  const market=scan.markets.find(m=>m.symbol==="BTCUSDT");
  const context=market.rows.map(b=>[...b.slice(0,6),b[0]+H-1,b[6],0,0,0,0]);
  const book={bid:market.bid,ask:market.ask,at:scan.quotedAt};
  return {scan,cloud:{context,rows:context.slice(-72),book}};
}
test("closed candles, UTC alignment and price validation",()=>{
  assert.equal(Quant.analyze(btc.slice(-199),archive.end),null);
  assert.equal(Quant.analyze(btc,archive.end+H),null);
  const invalid=structuredClone(btc);invalid[260]=invalid[259];
  assert.equal(Quant.analyze(invalid,archive.end),null);
  invalid[260]=[...btc[260]];invalid[260][4]=Infinity;
  assert.equal(Quant.analyze(invalid,archive.end),null);
  assert.throws(()=>Quant.policy({threshold:101}));
  assert.throws(()=>Quant.policy({risk:1.01}));
  assert.throws(()=>Quant.policy({reward:1.99}));
});
test("indicator seeds, VWAP in quote currency and deterministic bounded score",()=>{
  const q=Quant.analyze(btc.slice(-240),archive.end);
  assert.deepEqual(Quant.smooth([1,2,3,4],3),[null,null,2,3]);
  const day=btc.filter(b=>Math.floor(b[0]/86400000)===Math.floor(btc.at(-1)[0]/86400000));
  const sum=i=>day.reduce((n,b)=>n+b[i],0);
  assert.ok(Math.abs(q.vwap-sum(6)/sum(5))<1e-6);
  for(const n of [q.rsi,q.adx,q.score])assert.ok(n>=0&&n<=100);
  assert.equal(q.ema.length,4);
  for(const row of [...q.ema,...q.band,q.atr,q.supertrend,q.macd])assert.ok(Number.isFinite(row));
});
test("Wilder neutral state on a flat series and no entry into illiquid market",()=>{
  const rows=btc.slice(-240).map(([t])=>[t,1,1,1,1,0,0]);
  const q=Quant.analyze(rows,archive.end);
  assert.equal(q.rsi,50);assert.equal(q.ready,false);assert.equal(q.atr,0);assert.equal(q.adx,0);
});
test("out-of-sample changes never affect earlier fills",()=>{
  const subset=btc.slice(0,310);
  assert.deepEqual(Quant.backtest(btc,{},200,310),Quant.backtest(subset));
  const m=Quant.backtest(btc);assert.ok(m.fees>=0&&m.dd>=0&&m.equity>0);
  assert.ok(m.orders.every(o=>o.time>=btc[200][0]&&o.time<=btc.at(-1)[0]));
});
test("fixed point precision combines both lots and respects notional and tick sizes",()=>{
  const product={status:"TRADING",isSpotTradingAllowed:true,quoteAsset:"USDT",orderTypes:["MARKET"],
    quoteAssetPrecision:8,baseAssetPrecision:8,quoteOrderQtyMarketAllowed:true,filters:[
      {filterType:"PRICE_FILTER",tickSize:"0.05",minPrice:"0.05",maxPrice:"90000"},
      {filterType:"LOT_SIZE",stepSize:"0.002",minQty:"0.002",maxQty:"1000"},
      {filterType:"MARKET_LOT_SIZE",stepSize:"0.005",minQty:"0",maxQty:"0"},
      {filterType:"MIN_NOTIONAL",minNotional:"5",applyToMarket:true},
      {filterType:"NOTIONAL",minNotional:"5",maxNotional:"3000",applyMaxToMarket:true}]};
  assert.equal(SpotRules.floor("0.299999999999","0.01"),"0.29");
  const order=SpotRules.prepare(product,"BUY","10.003",20);
  assert.equal(order.price,"10.05");assert.equal(order.quantity,"1.99");
  assert.deepEqual(Object.keys(order.params),["quoteOrderQty"]);assert.ok(+order.params.quoteOrderQty<=20);
  assert.deepEqual(SpotRules.prepare(product,"SELL",10.003,null,1.9999).params,{quantity:"1.99"});
  assert.throws(()=>SpotRules.prepare(product,"BUY",10,4.99));
  assert.throws(()=>SpotRules.prepare(product,"BUY",10,21));
  assert.throws(()=>SpotRules.prepare({...product,filters:[]},"BUY",10,15));
});
test("risk budget includes fees, trailing stop never decreases, partial exits count once",()=>{
  const basis=100*Quant.gross,p={basis,atr:2,protect:Quant.plan(basis,2)};
  const budget=Quant.size(100,100,100,2,Quant.defaults);
  assert.ok(budget<=20&&budget>0&&budget/100/1.0005*p.protect.unit<=.5);
  assert.equal(Quant.size(100,4.5,100,2,{}),0);
  assert.equal(Quant.size(100,100,100,2,{},3),0);
  assert.ok(Math.abs(p.protect.target*Quant.net-basis-2*p.protect.unit)<1e-9);
  const first=Quant.manage(p,p.protect.target);assert.equal(first.fraction,.5);
  p.protect.partial=true;
  const stop=p.protect.stop;
  assert.equal(Quant.manage(p,p.protect.target),null);assert.ok(p.protect.stop>=stop);
  assert.equal(Quant.manage(p,stop-1).fraction,1);
  const m=Quant.metrics([{equity:100,time:0},{equity:96,time:H}],[
    {time:0,side:"BUY"},{time:1,side:"SELL",partial:true,realized:1},{time:2,side:"SELL",realized:-.25},
    {time:3,side:"BUY"},{time:4,side:"SELL",realized:-.5}]);
  assert.equal(m.closed,2);assert.equal(m.win,50);assert.equal(m.factor,1.5);assert.ok(Math.abs(m.dd-4)<1e-10);assert.equal(m.sharpe,null);
});
test("daily loss stays locked until Istanbul midnight",()=>{
  const t=Date.UTC(2026,11,23,20,30);
  const session=Risk.session(Risk.session(null,t,200),t+1,194);
  assert.equal(session.locked,true);assert.equal(Risk.session(session,t+2,202).locked,true);
  assert.equal(Risk.session(session,t+H,190).locked,false);
});
test("authenticated durable interlock blocks every dispatch and rejects stale resumes",async t=>{
  const {call,env}=await runtime(t);
  const initial=await call("health");
  env.PREVIEW=false;await call("control",{action:"halt"},401);env.PREVIEW=true;
  await call("control",{action:"halt"},403,{Origin:"https://example.org"});
  await call("control",{action:"settings",revision:0,settings:{...Quant.defaults,risk:2}},422);
  const locked=await call("control",{action:"halt"});
  assert.equal((await call("health")).control.halted,true);
  await call("cron",{},423);await call("testnet/order",{},423);await call("testnet/auto/tick",{},423);
  assert.equal((await call("paper/auto")).orders.length,0);
  await call("control",{action:"resume",revision:initial.control.revision},409);
  const unlocked=await call("control",{action:"resume",revision:locked.revision});
  assert.equal(unlocked.halted,false);
  assert.equal((await call("health")).control.events.length,2);
});
test("real multi-symbol replay, exclusions, paper idempotency and Testnet isolation",async t=>{
  const {call}=await runtime(t),{cloud,scan}=captured();
  const offline=t.mock.method(global,"fetch",async()=>{throw Error("No external requests in a replay");});
  const a=await call("cron",cloud),b=await call("cloud/tick",cloud);
  assert.equal(a.revision,b.revision);
  const s=await call("paper/auto/tick",{scan});
  assert.ok(s.buys>1&&s.positions.length<=5);
  assert.ok(s.decisions.some(d=>d.outcome==="correlation"));
  assert.ok(s.orders.every(o=>o.cost<=20.00000001&&o.fee>0));
  assert.ok(s.positions.every(p=>p.plan.stop<p.basis&&p.plan.target>p.basis));
  assert.ok(Math.abs(s.cash+s.positions.reduce((n,p)=>n+p.amount*p.basis,0)-s.realized-100)<1e-7);
  const again=await call("paper/auto/tick",{scan});
  assert.equal(again.revision,s.revision);assert.equal(again.orders.length,s.orders.length);
  const journal=await call("journal");
  assert.equal(journal.paper.open.length,s.positions.length);
  assert.ok(journal.paper.open.every(p=>p.entry.score>=0&&p.entry.score<=100&&Number.isFinite(p.entry.rsi)&&p.samples===1));
  assert.deepEqual(journal.paper.open, Object.values(s.journal.open));
  assert.equal((await call("paper/auto")).revision,s.revision);
  assert.equal((await call("testnet/auto/feed")).activity.recordedOrders,0);assert.equal(offline.mock.callCount(),0);
});
test("stale quote and mismatched candles never change portfolio holdings",async t=>{
  const {call}=await runtime(t),{cloud,scan}=captured(),bad=structuredClone(cloud);
  bad.rows=structuredClone(bad.rows);bad.rows[0][5]+=1;await call("cron",bad,422);
  assert.equal((await call("cloud")).revision,0);
  await call("cron",cloud);
  scan.quotedAt-=61000;await call("paper/auto/tick",{scan},422);
  const result=await call("paper/auto");assert.equal(result.cash,100);assert.equal(result.buys,0);
});
test("saved threshold gates all setups in the recorded universe",async t=>{
  const {call}=await runtime(t),{cloud,scan}=captured();
  const settings={...Quant.defaults,threshold:100};
  await call("control",{action:"settings",settings,revision:0});
  await call("cron",cloud);
  const s=await call("paper/auto/tick",{scan});
  assert.equal(s.buys,0);assert.ok(s.scan.rejects.score>0);assert.equal(s.history.length,1);
});
test("unpriced Testnet orders are blocked, vault survives reload and auth rejection without leaking material",async t=>{
  const {call,db}=await runtime(t);
  const credentials={key:randomBytes(32).toString("hex"),secret:randomBytes(32).toString("hex")};
  let denied=false;
  t.mock.method(global,"fetch",async input=>{
    const u=new URL(input);
    assert.equal(u.origin,"https://testnet.binance.vision");
    if(u.pathname==="/api/v3/time")return Response.json({serverTime:Date.now()});
    if(u.pathname==="/api/v3/exchangeInfo")return Response.json({symbols:[]});
    if(u.pathname==="/api/v3/ticker/bookTicker")return Response.json({symbol:"BTCUSDT",bidPrice:"10",askPrice:"10.01"});
    assert.equal(u.pathname,"/api/v3/account");
    return denied?Response.json({code:-2015},{status:401}):Response.json({uid:1,accountType:"SPOT",balances:[],canTrade:true});
  });
  await call("testnet/session",{credentials});
  assert.equal((await call("testnet")).saved,true);
  const state=db.prepare("select state from white_testnet_auto").get().state;
  for(const value of Object.values(credentials))assert.ok(!state.includes(value));
  await call("testnet/order",{side:"BUY",symbol:"BTCUSDT",amount:20,kind:"validate",id:"wa-"+"1".repeat(32)},422);
  denied=true;
  const result=await call("testnet/session",{},502);
  assert.match(result.error,/-2015/);assert.equal((await call("testnet")).saved,true);
});
