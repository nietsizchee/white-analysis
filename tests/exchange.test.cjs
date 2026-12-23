const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const X=require('../web/exchange.js'), E=require('../web/engine.js');
const spot="https://data-api.binance.vision", demo="https://testnet.binance.vision";
const base=Date.UTC(2026,0,1,0,5), reply=(v,status=200,headers={})=>Response.json(v,{status,headers});
test("429 and 418 suspend a host until Retry-After, 451 isolated from Spot",async()=>{
 for(const status of [418,429,451]){
  let now=base, hits=0;
  const x=X.create({now:()=>now,sleep:async n=>now+=n,request:async url=>{
    if(url.origin===demo&&hits++===0)return reply({},status,{"retry-after":"30"});
    return reply({serverTime:now});
  }});
  await assert.rejects(x.time(demo),{httpStatus:status});
  await assert.rejects(x.time(demo),{httpStatus:status});
  assert.equal(hits,1);assert.equal(await x.time(),base);
  now+=30001;assert.equal(await x.time(demo),now);
 }
});
test("bounded GET retry, midpoint skew correction and base-volume OHLCV",async()=>{
 let now=base,hits=0;
 const mock=X.create({now:()=>now,sleep:async n=>now+=n,request:async(url,opts)=>{
  assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');
  if(++hits===1)return reply({},503);
  if(url.pathname.endsWith('time')){now+=200;return reply({serverTime:now+2900});}
  assert.equal(url.searchParams.get('symbol'),'BTCUSDT');
  const end=Number(url.searchParams.get('endTime'));
  assert.equal(end,base-300001);
  return reply([[end-3599999,"3","4","2","3","5",end,"15",1,0,0,0]]);
 }});
 const t=await mock.time();assert.equal(t,now+3000);
 assert.deepEqual(await mock.fetchOHLCV("BTC/USDT","1h",1),[[base-3900000,3,4,2,3,5]]);
 assert.equal(hits,3);
 await assert.rejects(mock.read(spot+'/api/v3/order'),{name:'BadRequest'});
 await assert.rejects(mock.read('https://example.com/api/v3/time'),{name:'BadRequest'});
});
test("reject stale server time, malformed response and invalid intervals",async()=>{
 const mock=X.create({now:()=>base,request:async()=>reply({serverTime:base-30000})});
 await assert.rejects(mock.time(),{name:'InvalidNonce'});
 await assert.rejects(mock.rows("BTCUSDT","2m"));
 await assert.rejects(X.create({request:async()=>new Response("bad")}).time(),{name:"BadResponse"});
});
test("Wilder RSI stable for flat series and independent of future bars",()=>{
 const prices=[44.34,44.09,44.15,43.61,44.33,44.83,45.10,45.42,45.84,46.08,45.89,46.03,45.61,46.28,46.28,46];
 assert.equal(E.rsi(prices,14).toFixed(2),"70.46");
 assert.equal(E.rsi(prices).toFixed(2),"66.25");
 assert.equal(E.rsi(Array(30).fill(1)),50);
 assert.equal(E.rsi([1,2]),null);
});
function mockWorker(request){
 const ctx={URL,URLSearchParams,TextEncoder,crypto:require('node:crypto').webcrypto,AbortSignal,fetch:request,
  setTimeout:fn=>fn(), Date:class extends Date{static now(){return base;}}};
 vm.runInNewContext(fs.readFileSync("web/exchange.js","utf8")+"\n"+fs.readFileSync("server/worker.mjs","utf8").split("export default")[0],ctx);
 return (method,path)=>ctx.testnetCall({BINANCE_TESTNET_KEY:"fixture",BINANCE_TESTNET_SECRET:"fixture"},method,path,{});
}
test("signed GET re-syncs once on -1021, POST timeout never retried",async()=>{
 let clocks=0,gets=0,posts=0;
 const call=mockWorker(async(url,opts)=>{
  assert.equal(url.origin,demo);
  if(url.pathname.endsWith("time"))return reply({serverTime:base+1000*++clocks});
  if(opts.method==="POST"){posts++;throw new TypeError("offline");}
  assert.equal(Number(url.searchParams.get("timestamp")),base+clocks*1000);
  return ++gets===1?reply({code:-1021},400):reply({canTrade:true});
 });
 assert.equal((await call("GET","/api/v3/account")).canTrade,true);assert.equal(clocks,2);
 await assert.rejects(call("POST","/api/v3/order"),/doğrulanmadan/);assert.equal(posts,1);
});
test("restricted time endpoint prevents authenticated calls",async()=>{
 let calls=0;
 const call=mockWorker(async(url,opts)=>{calls++;assert.equal(opts.headers,undefined);return reply({},451);});
 await assert.rejects(call("GET","/api/v3/account"),{sourceStatus:451});
 assert.equal(calls,1);
});
