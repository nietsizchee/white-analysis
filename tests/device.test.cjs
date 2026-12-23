"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const vm=require("node:vm"), fs=require("node:fs");
const {webcrypto,createHmac}=require("node:crypto");
const srv=fs.readFileSync("server/testnet-auto.mjs","utf8");
const core=[...srv.matchAll(/\/\/ shared-demo:start\n([\s\S]*?)\/\/ shared-demo:end/g)].map(m=>m[1]).join("\n");
const client=fs.readFileSync("server/device-client.mjs","utf8").replace("/* shared engine */",()=>core).replace("export async","async");
function runtime(fields={}) {
  const ctx={crypto:webcrypto,TextEncoder,TextDecoder,Date,URL,URLSearchParams,setTimeout,clearTimeout,
    SpotExchange:{time:async()=>Date.now()},Technical:require("../web/technical.js"),PortfolioRisk:require("../web/risk.js"),...fields};
  ctx.hmac=vm.runInNewContext(client+"\nhmac",ctx);
  return ctx;
}
test("device REST restriction stops all WebSocket and account requests",async()=>{
  let opens=0;
  const ctx=runtime({SpotExchange:{time:async host=>{
    assert.equal(host,"https://testnet.binance.vision");throw Object.assign(new Error("restricted"),{httpStatus:451});
  }},WebSocket:class{constructor(){opens++;}}});
  await assert.rejects(ctx.openDemo(),{httpStatus:451});assert.equal(opens,0);
});
test("signed device check sends HMAC only to official demo WS and never places an order",async()=>{
  const events=[];
  class WS {
    constructor(host){assert.equal(host,"wss://ws-api.testnet.binance.vision/ws-api/v3");this.readyState=1;queueMicrotask(()=>this.onopen());}
    send(raw){
      const {method,params,id}=JSON.parse(raw);
      events.push(method);
      let result={serverTime:Date.now()};
      if(method==="account.status"){
        const {signature,...fields}=params;
        assert.equal(fields.apiKey,"fixture");
        assert(!raw.includes("dummy-secret"));
        const message=Object.keys(fields).sort().map(k=>k+"="+fields[k]).join("&");
        assert.equal(signature,createHmac("sha256","dummy-secret").update(message).digest("hex"));
        result={uid:101,accountType:"SPOT",canTrade:true,balances:[]};
      }
      this.onmessage({data:JSON.stringify({id,status:200,result})});
    }
    close(){this.readyState=3;}
  }
  const ctx=runtime({WebSocket:WS});
  const session=await ctx.openDemo(), access={key:"fixture",signer:await ctx.hmac("dummy-secret")};
  assert.equal((await ctx.checkAccount(session,access)).uid,101);
  await assert.rejects(ctx.checkAccount(session,{...access,uid:"102"}),/değişti/);
  assert.deepEqual(events,["time","account.status","account.status"]);session.close();
});
test("private panel device choice cannot overwrite active positions or credentials",async()=>{
  const ctx={ApiError:Error,Date};vm.runInNewContext(srv,ctx);
  const id=webcrypto.randomUUID(), second=webcrypto.randomUUID();
  let current={enabled:true,positions:{},pending:null,sealed:{data:"fixture"},ledger:{buys:0}};
  let writes=0;
  ctx.autoSave=async (db,old,patch)=>{current={...old,...patch};writes++;return current;};
  const invoke=(action,deviceId=id,state=current)=>ctx.deviceMode(null,state,{action,deviceId});
  assert.equal((await invoke("check")).active,false);
  for(const change of [{pending:{}},{positions:{BTCUSDT:{amount:1}}},{dust:{ETHUSDT:.2}}])
    await assert.rejects(invoke("claim",id,{...current,...change}),/cihaz/);
  assert.equal(writes,0);await invoke("claim");
  assert.equal(current.enabled,false);assert.equal(current.sealed.data,"fixture");
  assert.equal((await invoke("check")).active,true);
  await assert.rejects(invoke("claim",second),/başka/);
  await assert.rejects(ctx.autoConfigure({json:async()=>({enabled:true})},{},null,current),/cihaz/);
  await invoke("release");assert.equal(current.enabled,false);assert.equal(current.deviceId,null);
});
test("device keys are nonextractable and remembered credentials contain no plaintext API key",async()=>{
  const ctx=runtime();
  const saved=await ctx.remember({key:"dummy-public-key",signer:await ctx.hmac("dummy-secret"),uid:"102"});
  assert(!JSON.stringify(saved).includes("dummy"));
  assert.equal(saved.signer.extractable,false);assert.equal(saved.wrap.extractable,false);
  assert.equal((await ctx.restore(structuredClone(saved))).key,"dummy-public-key");
});
test("lost order answers are never resubmitted, a stop before dispatch clears only the unsent intent",async()=>{
  const ctx=runtime();
  const pending={id:"wa-auto-"+"b".repeat(28),symbol:"ETHUSDT",side:"BUY",amount:{quoteOrderQty:"20.00"}};
  let state={...ctx.initial("102"),pending};
  const methods=[];
  const db={save:async(s,patch)=>(state={...s,...patch})};
  const access={authorize:async()=>{throw Error("stopped");},socket:{signed:async (_,m)=>{methods.push(m);throw Error("offline");}}};
  await assert.rejects(ctx.autoSettle(db,state,access,true),/stopped/);
  assert.equal(state.pending,null);assert.equal(methods.length,0);
  state.pending=pending;
  access.authorize=async id=>assert.equal(id,pending.id);
  await assert.rejects(ctx.autoSettle(db,state,access,true),/offline/);
  await assert.rejects(ctx.autoSettle(db,state,access,false),/offline/);
  assert.equal(state.pending.id,pending.id);assert.deepEqual(methods,["order.place","order.status"]);
  await assert.rejects(ctx.testnetCall(access,"POST","/api/v3/order",{...pending,type:"MARKET",newClientOrderId:pending.id,quoteOrderQty:"20.01"}),/risk/);
  assert.equal(methods.length,2);
});
test("device account mismatch and read-only recovery never place a trade",async()=>{
  const ctx=runtime(), methods=[];
  const state={...ctx.initial("121"),pending:{side:"BUY",symbol:"ETHUSDT",started:Date.now()-90000,id:"wa-auto-"+"a".repeat(28)}};
  const env={load:async()=>state,access:{socket:{signed:async (_,m)=>{methods.push(m);return {status:"NEW"};}}}};
  const result=await ctx.runScan(env);
  assert.equal(result.pending.id,state.pending.id);assert.deepEqual(methods,["order.status"]);
});
test("complete flat closed-candle scan shares the risk engine and emits no synthetic order",async()=>{
  const hour=3600000,end=Math.floor(Date.now()/hour)*hour;
  const rows=Array.from({length:105},(_,i)=>[end-(105-i)*hour,100,101,99,100,50000]);
  const scan={capturedAt:Date.now(),universe:1,eligible:1,breadth:1,complete:true,excluded:{},
    markets:[{symbol:"BTCUSDT",bid:100,ask:100.1,volume:5e6,rows}]};
  const methods=[];
  const ctx=runtime({SpotExchange:{time:async()=>Date.now(),read:async url=>url.pathname.includes("exchangeInfo")?
    {symbols:[{symbol:"BTCUSDT",status:"TRADING",isSpotTradingAllowed:true,quoteAsset:"USDT",orderTypes:["MARKET"]}]}:
    [{symbol:"BTCUSDT",bidPrice:"100",askPrice:"100.1"}]}});
  let state=ctx.initial("107");
  const env={load:async()=>state,save:async(old,c)=>(state={...old,...c}),cloud:async()=>({state:{last:end-hour}}),
    access:{uid:"107",socket:{signed:async (_,method)=>{methods.push(method);return {accountType:"SPOT",uid:107,canTrade:true,balances:[]};}}}};
  const result=await ctx.runScan(env,scan);
  assert.equal(result.checked,end-hour);assert.equal(result.scan.evaluated,1);assert.equal(result.ledger.buys,0);
  await ctx.runScan(env,scan);assert.deepEqual(methods,["account.status"]);
});
