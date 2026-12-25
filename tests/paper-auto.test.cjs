const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),vm=require("node:vm");
const risk=require("../web/risk.js");
const Quant=require("../web/quant.js");
const TradeJournal=require("../web/journal-core.js");
const now=Date.UTC(2026,11,23,12,7), hour=3600000;
class ApiError extends Error {constructor(msg,status){super(msg);this.status=status;}}
const context={URL,AbortSignal,marketOrigin:"https://data-api.binance.vision",MultiStrategy:{evaluate:(h,rows)=>rows?{flags:{classic:false,momentum:true,breakout:false,pullback:false},chosen:["momentum"],feasible:true,price:100,score:8,reasons:["Momentum"]}:null},ApiError,PortfolioRisk:risk,Quant,TradeJournal,Technical:{evaluate:r=>r.signal},structuredClone,Date,Math,Map,Set,Object,Number};
context.SpotExchange=require("../web/exchange.js").create({request:(...args)=>context.fetch(...args)});
const f=vm.runInNewContext(fs.readFileSync("server/testnet-auto.mjs","utf8")+"\n"+fs.readFileSync("server/paper-auto.mjs","utf8")+"\n({multiPaperInitial,multiPaperStep,multiPaperStatus,livePaperStatus})",context);
function item(symbol,i,entry=true,exit=false){const rows=Array.from({length:105},(_,j)=>[now,j,0,0,100+Math.sin(j*(i+1)/3)*2,1000]);rows.signal={entry,exit,upperTrend:true,score:10-i,price:100,atr:1,reasons:["fixture"]};return {symbol,rows,bid:100,ask:100.1,volume:2e6};}
function scan(markets){return {capturedAt:now,universe:markets.length,eligible:markets.length,complete:true,excluded:{testnet:0,quality:0,volume:0,spread:0,missing:0},breadth:.8,markets};}
test("independent paper engine supports multiple, at most five, no cash overspend and same-hour idempotence",()=>{
 const input=scan(["BTC","ETH","SOL","XRP","BNB","ADA","DOGE"].map((x,i)=>item(x+"USDT",i)));
 const initial=f.multiPaperInitial(),s=f.multiPaperStep(initial,input,now);
 assert.ok(s.buys>1&&s.buys<=5);assert.ok(s.cash>=0);assert.equal(initial.cash,100);assert.equal(initial.buys,0);
 assert.ok(s.fees>0);assert.ok(f.multiPaperStatus(s).equity<100);assert.strictEqual(f.multiPaperStep(s,input,now),s);
});
test("no signal means no trade; incomplete and stale inputs rejected",()=>{
 const initial=f.multiPaperInitial(),input=scan([item("BTCUSDT",0,false)]);
 assert.equal(f.multiPaperStep(initial,input,now).buys,0);
 assert.throws(()=>f.multiPaperStep(initial,{...input,complete:false},now));
 assert.throws(()=>f.multiPaperStep(initial,{...input,capturedAt:now-hour},now));
 assert.strictEqual(f.multiPaperStep({...initial,enabled:false},input,now).checked,null);
});
test("exit records realized amount once and cannot repurchase same symbol",()=>{
 const p=f.multiPaperInitial();p.positions.BTCUSDT={amount:.1,basis:100,atr:1};p.cash=90;
 const s=f.multiPaperStep(p,scan([item("BTCUSDT",0,true,true)]),now);
 assert.equal(s.sells,1);assert.equal(s.buys,0);assert.equal(s.positions.BTCUSDT,undefined);assert.ok(s.realized<0);
});

test("legacy ATR profit-taking remains active below one USDT net profit",()=>{
 const initial=f.multiPaperInitial();
 initial.cash=80;initial.positions.BTCUSDT={amount:.2,basis:100,atr:1};
 const below=item("BTCUSDT",0,false);below.bid=below.ask=102.9;
 const waiting=f.multiPaperStep(initial,scan([below]),now);
 assert.equal(waiting.sells,0);assert.equal(waiting.positions.BTCUSDT.amount,.2);

 const target=item("BTCUSDT",0,false);target.bid=target.ask=103;
 const closed=f.multiPaperStep(initial,scan([target]),now);
 assert.equal(closed.sells,1);assert.equal(closed.positions.BTCUSDT,undefined);
 assert.ok(closed.orders[0].realized<1);
 assert.equal(closed.orders[0].reason,"ATR kâr al");
});

test("3.1 policy partial and final targets remain while net target closes remaining size",()=>{
 const policy={...Quant.defaults,reward:6};
 const initial=f.multiPaperInitial();
 initial.cash=90;initial.positions.BTCUSDT={
   amount:.1,basis:100,atr:1,protect:{...Quant.plan(100,1,policy),partial:true}
 };
 const under=item("BTCUSDT",0,false);under.bid=under.ask=110.1;
 const waiting=f.multiPaperStep(initial,scan([under]),now,{policy});
 assert.equal(waiting.sells,0);assert.equal(waiting.positions.BTCUSDT.amount,.1);

 const over=item("BTCUSDT",0,false);over.bid=over.ask=110.2;
 const closed=f.multiPaperStep(initial,scan([over]),now,{policy});
 assert.equal(closed.sells,1);assert.equal(closed.positions.BTCUSDT,undefined);
 assert.ok(closed.orders[0].realized>=1);
 assert.equal(closed.orders[0].reason,"Net kâr hedefi 1 USDT");

 const target=f.multiPaperInitial();
 target.cash=80;target.positions.BTCUSDT={amount:.2,basis:100,atr:1,protect:Quant.plan(100,1,Quant.defaults)};
 const finalBid=target.positions.BTCUSDT.protect.final;
 const final=f.multiPaperStep(target,scan([Object.assign(item("BTCUSDT",0,false),{bid:finalBid,ask:finalBid})]),now,{policy:Quant.defaults});
 assert.equal(final.sells,1);assert.equal(final.orders[0].reason,"Son kâr hedefi");
});

test("policy keeps below-target partial exits and stop-loss ahead of the net target",()=>{
 const policy={...Quant.defaults};
 const partial=f.multiPaperInitial();
 partial.cash=80;partial.positions.BTCUSDT={amount:.2,basis:100,atr:1,protect:Quant.plan(100,1,policy)};
 const firstTarget=item("BTCUSDT",0,false);firstTarget.bid=firstTarget.ask=104.5;
 const reduced=f.multiPaperStep(partial,scan([firstTarget]),now,{policy});
 assert.equal(reduced.sells,1);assert.equal(reduced.orders[0].partial,true);
 assert.equal(reduced.orders[0].reason,"İlk kâr hedefi");assert.equal(reduced.positions.BTCUSDT.amount,.1);

 const stop=f.multiPaperInitial();
 stop.cash=80;stop.positions.BTCUSDT={amount:.2,basis:100,atr:1,protect:Quant.plan(100,1,policy)};
 const belowStop=item("BTCUSDT",0,false);belowStop.bid=belowStop.ask=97;
 const stopped=f.multiPaperStep(stop,scan([belowStop]),now,{policy});
 assert.equal(stopped.sells,1);assert.equal(stopped.orders[0].reason,"ATR zarar durdur");

 const trend=f.multiPaperInitial();
 trend.cash=80;trend.positions.BTCUSDT={amount:.2,basis:100,atr:1,protect:Quant.plan(100,1,policy)};
 const breakdown=item("BTCUSDT",0,false,true);breakdown.bid=breakdown.ask=100;
 const exited=f.multiPaperStep(trend,scan([breakdown]),now,{policy});
 assert.equal(exited.sells,1);assert.equal(exited.orders[0].reason,"Trend veya destek kırılımı");
});

test("multi strategy only trades with fresh verified short data and preserves per-hour idempotence",()=>{
 const p=f.multiPaperInitial(), m=item("BTCUSDT",0,false);
 const input={...scan([m]),multiFrame:true,quotedAt:now};
 assert.throws(()=>f.multiPaperStep(p,input,now));
 m.fastRows=[1];
 assert.throws(()=>f.multiPaperStep(p,{...input,quotedAt:now-61000},now));
 const s=f.multiPaperStep(p,input,now);assert.equal(s.buys,1);assert.equal(s.scan.strategies.momentum,1);assert.equal(s.scan.mode,"multi");assert.equal(s.positions.BTCUSDT.strategies[0],"momentum");assert.strictEqual(f.multiPaperStep(s,input,now),s);
});

test("a held pair does not prevent additional qualifying pairs from being bought",()=>{
 const state=f.multiPaperInitial();
 state.cash=80;
 state.positions.BTCUSDT={amount:.2,basis:100,atr:1};
 const pairs=[item("BTCUSDT",0),item("ETHUSDT",1),item("SOLUSDT",2)];
 const next=f.multiPaperStep(state,scan(pairs),now);
 assert.equal(next.buys,2);
 assert.equal(next.positions.BTCUSDT.amount,.2);
 assert.equal(next.scan.candidates.find(candidate=>candidate.symbol==="BTCUSDT").outcome,"holding");
 assert.equal(next.scan.candidates.filter(candidate=>candidate.outcome==="bought").length,2);
});

test("live bid updates net valuation without changing the saved portfolio",async()=>{
 const state=f.multiPaperInitial();
 state.cash=80;
 state.positions.BTCUSDT={amount:.2,basis:100,atr:1};
 state.marks.BTCUSDT=100;
 state.lastSuccess=now-5000;
 context.fetch=async url=>{
   assert.equal(url.origin,"https://data-api.binance.vision");
   assert.equal(url.pathname,"/api/v3/ticker/bookTicker");
   assert.deepEqual(JSON.parse(url.searchParams.get("symbols")),["BTCUSDT"]);
   return {ok:true,json:async()=>[{symbol:"BTCUSDT",bidPrice:"110"}]};
 };
 const live=await f.livePaperStatus(state);
 assert.equal(live.quoteMode,"live");
 assert.equal(live.positions[0].mark,110);
 assert.ok(Math.abs(live.unrealized-(22*.9995*.999-20))<1e-9);
 assert.ok(Math.abs(live.equity-(100+live.unrealized))<1e-9);
 assert.equal(state.marks.BTCUSDT,100);
 context.fetch=async()=>({ok:false});
 const stale=await f.livePaperStatus(state);
 assert.equal(stale.quoteMode,"stale");
 assert.equal(stale.quotedAt,state.lastSuccess);
 assert.equal(stale.positions[0].mark,100);
});
test("paper rejects when spread and costs consume a 3 ATR move",()=>{
 const m=item("BTCUSDT",0);m.fastRows=[1];m.rows.signal.atr=.2;m.ask=100.39;
 const input={...scan([m]),multiFrame:true,quotedAt:now};
 const s=f.multiPaperStep(f.multiPaperInitial(),input,now);
 assert.equal(s.buys,0);assert.equal(s.scan.candidates[0].outcome,"cost");assert.equal(s.cash,100);
});
test("unique closed simulation fill, cash reconciliation and planned loss cap",()=>{
 const initial=f.multiPaperInitial(),s=f.multiPaperStep(initial,scan([item('BTCUSDT',0)]),now);
 const p=f.multiPaperStatus(s).positions[0],o=s.orders[0];
 assert.ok(p.plan.loss<=.4);assert.ok(o.id.startsWith("paper-"));
 assert.equal(o.status,"closed");assert.equal(o.filled,p.amount);assert.equal(o.remaining,0);
 assert.equal(o.cashAfter,s.cash);assert.ok(Math.abs(s.cash+p.amount*p.basis-100)<1e-9);
 assert.equal(o.candle,now-now%hour);assert.equal(o.executedAt,now);
 assert.equal(initial.cash,100);
});
test("trailing stop only tightens, actual gap price determines proceeds",()=>{
 const initial=f.multiPaperInitial();
 initial.positions.BTCUSDT={amount:.2,basis:100,atr:1};initial.cash=80;
 const tick=(s,i,bid)=>{
   const m=item("BTCUSDT",0,false);m.ask=m.bid=bid;
   return f.multiPaperStep(s,{...scan([m]),capturedAt:now+i*hour},now+i*hour,{trail:true});
 };
 const a=tick(initial,0,102.5),b=tick(a,1,101.5),c=tick(b,2,99);
 assert.equal(a.positions.BTCUSDT.peakBid,102.5);
 assert.equal(b.positions.BTCUSDT.peakBid,102.5);
 assert.equal(f.multiPaperStatus(b).positions[0].plan.stop,98);
 assert.equal(c.sells,1);assert.equal(c.orders[0].reason,"İz süren stop");
 assert.equal(c.orders[0].price,99*.9995);assert.ok(c.realized<0);
 assert.equal(c.buys,0);
});
test("daily paper lock prevents buys but keeps exits active",()=>{
 const p=f.multiPaperInitial();p.cash=78;p.positions.BTCUSDT={amount:.2,basis:100,atr:1};
 p.session=risk.session(null,now,100);
 const s=f.multiPaperStep(p,scan([item("BTCUSDT",0,false,true),item("ETHUSDT",1)]),now);
 assert.ok(s.session.locked);assert.equal(s.buys,0);assert.equal(s.sells,1);
});
