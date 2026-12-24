const test=require("node:test"),assert=require("node:assert/strict"),J=require("../web/journal-core");
const t=1798099200000,q={score:78,rsi:74,adx:15,atr:2,macd:.1,vwap:99,trend:true,reasons:["RSI","EMA 9/21"],bos:true,end:t};
const buy={id:"a",symbol:"BTCUSDT",side:"BUY",time:t,price:100,amount:1,fee:.1};
const snap=J.snapshot(q,["classic"],"entry",{initialStop:98,stop:98},t);
test("partial exits count as one round trip, preserve exact net P/L and snapshots",()=>{
 const j=J.seed([]);J.apply(j,buy,snap);J.observe(j,"BTCUSDT",105,t);J.observe(j,"BTCUSDT",97,t+3600000);
 J.apply(j,{...buy,id:"b",side:"SELL",time:t+3600000,amount:.5,realized:1,partial:true},snap);
 assert.equal(J.report(j,t+3600000).closed,0);
 J.apply(j,{...buy,id:"c",side:"SELL",time:t+7200000,amount:.5,realized:-2,partial:false},snap);
 const r=J.report(j,t+7200000);assert.equal(r.closed,1);assert.equal(r.net,-1);assert.equal(r.winRate,0);assert.equal(r.trades[0].entry.score,78);
 assert.ok(r.trades[0].mfe>0&&r.trades[0].mae<0);assert.ok(r.errors.some(x=>x.name.includes("ADX")));
 assert.equal(r.scorecard.find(x=>x.name==="Formasyon: bos").n,1);
});
test("legacy entry stays unknown, orphan exits not counted, report windows bounded",()=>{
 const j=J.seed([buy,{...buy,id:"b",side:"SELL",time:t+1,realized:2},{...buy,id:"c",side:"SELL",time:t+2,realized:3}]);
 const r=J.report(j,t+2);assert.equal(r.legacy,1);assert.equal(r.scorecard.length,0);assert.equal(r.unmatched.length,1);assert.equal(r.net,2);
 assert.equal(J.report(j,t+8*86400000).closed,0);
});
