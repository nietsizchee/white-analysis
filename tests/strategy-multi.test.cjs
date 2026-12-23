const test=require("node:test"),assert=require("node:assert/strict"),M=require("../web/strategy-multi.js");
const end=Date.UTC(2026,11,23,12,5),interval=300000;
const rows=Array.from({length:96},(_,i)=>{let x=100+i*.03+Math.sin(i*.5)*.1;return [end-(96-i)*interval,x,x+.2,x-.2,x+.02,1000];});
const hourly={price:103,atr:.8,entry:true,exit:false,upperTrend:true,indicators:{trend:true,macd:true}};
test("closed 5m and 15m alignment; deterministic flags",()=>{
 const s=M.evaluate(hourly,rows,end);assert.ok(s);assert.equal(s.fiveClosed,end);assert.equal(s.fifteenClosed,end-end%900000);assert.equal(s.flags.classic,true);assert.deepEqual(s,M.evaluate(hourly,rows,end));
});
test("reject missing, repeated, open, malformed or stale short candles",()=>{
 for(const r of [rows.slice(1),[rows[0],...rows.slice(0,-1)],rows.map((r,i)=>i===95?[end,...r.slice(1)]:r),rows.map((r,i)=>i===12?[r[0],r[1],0,...r.slice(3)]:r)])assert.equal(M.evaluate(hourly,r,end),null);
 assert.equal(M.evaluate(hourly,rows,end+interval),null);
});
test("no price or invented signal on missing data",()=>{assert.equal(M.evaluate(hourly,undefined,end),null);const out=M.evaluate({...hourly,atr:.00001,entry:false},rows,end);assert.equal(out.feasible,false);assert.equal(out.chosen.length,0);});
test("breakout requires a later close, rejects a retreat and records two peaks",()=>{
 const q=Array.from({length:31},(_,i)=>({t:i*900000,high:100,low:96,close:99,volume:1}));
 const f={t:31*900000,high:102,close:101};
 q.at(-1).high=102;q.at(-1).close=101;
 assert.ok(M.confirmation(q,f,hourly).confirmed);
 assert.ok(!M.confirmation(q,{...f,t:f.t-300000},hourly).confirmed);
 assert.ok(M.confirmation(q,{...f,close:99},hourly).failed);
 q[20].high=105;q[26].high=106;q.at(-1).close=95;q.at(-1).low=94;
 assert.ok(M.confirmation(q,{...f,close:95},hourly).doubleTop);
});
