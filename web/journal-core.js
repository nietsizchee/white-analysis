"use strict";
// Audit-only: no signal, sizing, order or risk-policy decisions are modified.
const TradeJournal=(()=>{
 const DAY=86400000, net=.999*.9995;
 const number=x=>Number.isFinite(x)?x:null;
 const strings=x=>Array.isArray(x)?x.filter(v=>typeof v==="string"): [];
 const pct=(x,b)=>Number.isFinite(x)&&b>0?100*x/b:null;
 function snapshot(q,strategies,reason,plan,at,market={}){
  return {at:number(at),candle:number(q?.end),strategies:strings(strategies),reason:reason??null,score:number(q?.score),
   rsi:number(q?.rsi),macdHistogram:number(q?.macd),adx:number(q?.adx),vwap:number(q?.vwap),atr:number(q?.atr),
   ema:Array.isArray(q?.ema)?q.ema.map(number):null,trend:typeof q?.trend==="boolean"?(q.trend?"up":"down"):null,
   supertrend:number(q?.supertrend),bollinger:Array.isArray(q?.band)?q.band.map(number):null,
   factors:strings(q?.reasons),patterns:["bos","choch","fvg","engulf","pin"].filter(k=>q?.[k]===true),
   stop:number(plan?.stop),initialStop:number(plan?.initialStop),target:number(plan?.target),final:number(plan?.final),
   bid:number(market.bid),ask:number(market.ask),volume:number(market.volume),breadth:number(market.breadth)};
 }
 function create(){return {version:1,open:{},closed:[],unmatched:[]};}
 function quantity(o){return number(o.amount??o.size??o.filled);}
 function apply(j,o,snap=null){
  const symbol=o.symbol??"BTCUSDT",qty=quantity(o),price=number(o.price),fee=number(o.fee),time=number(o.executedAt??o.time);
  if(!(qty>0&&price>0&&time!==null))return;
  const id=o.id??[symbol,o.side,time,qty,price].join(":");
  if(o.side==="BUY"){
   if(j.open[symbol])return; // existing position: never merge unrelated lots
   const cost=fee===null?null:price*qty+fee;
   j.open[symbol]={id,symbol,time,qty,remaining:qty,cost,entryPrice:price,entry:snap,entryReason:o.reason??null,
    exits:[],mfe:null,mae:null,samples:0,coverage:snap?"observed":"legacy"};
   return;
  }
  if(o.side!=="SELL")return;
  const t=j.open[symbol];
  if(!t||qty>t.remaining+Math.max(1e-9,t.qty*1e-8)){
   j.unmatched.push({id,symbol,time,quantity:qty,realized:number(o.realized),reason:o.reason??null,partial:!!o.partial,exit:snap});return;
  }
  if(t.exits.some(x=>x.id===id))return;
  t.exits.push({id,time,quantity:qty,price,fee,realized:number(o.realized),reason:o.reason??null,partial:!!o.partial,exit:snap});
  t.remaining=Math.max(0,t.remaining-qty);
  if(o.partial===true)return;
  if(t.remaining>Math.max(1e-9,t.qty*1e-8)){t.coverage="incomplete";} 
  const all=t.exits.every(x=>x.realized!==null);
  t.closedAt=time;t.durationMs=time-t.time;t.realized=all?t.exits.reduce((n,x)=>n+x.realized,0):null;
  t.returnPct=t.coverage==="incomplete"?null:pct(t.realized,t.cost);
  t.diagnosis=diagnose(t);
  j.closed.push(t);delete j.open[symbol];
 }
 function seed(orders){
  const j=create();for(const o of [...(orders??[])].sort((a,b)=>(a.executedAt??a.time)-(b.executedAt??b.time)))apply(j,o,o.journalSnapshot??null);
  return j;
 }
 function observe(j,symbol,bid,time){
  const t=j.open[symbol];if(!t||!(bid>0&&t.cost>0)||t.lastObserved===time)return;
  const basis=t.cost/t.qty, r=100*(bid*net/basis-1);
  t.mfe=t.mfe===null?Math.max(0,r):Math.max(t.mfe,r);t.mae=t.mae===null?Math.min(0,r):Math.min(t.mae,r);
  t.samples++;t.lastObserved=time;
 }
 function diagnose(t){
  if(!Number.isFinite(t.realized))return {kind:"unknown",labels:["Net sonuç eksik"]};
  const e=t.entry,labels=[];
  if(t.realized<0){
   if(e?.adx!=null&&e.adx<20&&e.strategies.some(s=>/classic|momentum|trend|ortalama/i.test(s)))labels.push("Düşük ADX ile trend girişi");
   if(e?.rsi!=null&&e.rsi>70)labels.push("Yüksek RSI ile giriş");
   if(e?.atr>0&&e.initialStop!=null&&t.entryPrice>e.initialStop&&(t.entryPrice-e.initialStop)/e.atr<1.5)labels.push("ATR’ye göre dar başlangıç stopu");
   if(t.exits.some(x=>/stop|zarar durdur/i.test(x.reason??"")))labels.push("Stop ile kapanış");
   if(t.exits.some(x=>/trend|destek/i.test(x.reason??"")))labels.push("Trend veya destek bozulması");
   if(!labels.length)labels.push(e?"Belirgin kural ihlali saptanmadı":"Giriş verisi eksik");
   return {kind:"loss",labels};
  }
  if(t.realized>0)return {kind:"win",labels:e?.factors.length?e.factors:["Giriş faktörleri kaydedilmemiş"]};
  return {kind:"flat",labels:["Başabaş"]};
 }
 function report(j,now){
  const from=now-7*DAY,closed=j.closed.filter(t=>t.closedAt>=from&&t.closedAt<=now);
  const eligible=closed.filter(t=>Number.isFinite(t.realized)&&t.coverage!=="incomplete");
  const groups=new Map(),errors=new Map();
  for(const t of eligible){
   if(t.realized<0)for(const label of t.diagnosis.labels)errors.set(label,(errors.get(label)??0)+1);
   if(!t.entry)continue;
   const e=t.entry,keys=[...e.strategies.map(s=>"Strateji: "+s),...e.patterns.map(s=>"Formasyon: "+s),
    ...e.factors.map(s=>"Onay: "+s),...(e.strategies.length?["Kurulum: "+[...e.strategies,...e.patterns].join(" + ")]:[])];
   for(const k of new Set(keys)){
    const a=groups.get(k)??{name:k,n:0,wins:0,net:0,returnSum:0,returnN:0};
    a.n++;a.wins+=Number(t.realized>0);a.net+=t.realized;
    if(Number.isFinite(t.returnPct)){a.returnSum+=t.returnPct;a.returnN++;}
    groups.set(k,a);
   }
  }
  const scorecard=[...groups.values()].map(a=>({...a,winRate:100*a.wins/a.n,avgReturn:a.returnN?a.returnSum/a.returnN:null})).sort((a,b)=>b.n-a.n||a.name.localeCompare(b.name));
  const netPnl=eligible.reduce((n,t)=>n+t.realized,0),wins=eligible.filter(t=>t.realized>0).length;
  return {from,to:now,closed:closed.length,valid:eligible.length,legacy:closed.filter(t=>!t.entry).length,wins,winRate:eligible.length?100*wins/eligible.length:null,net:netPnl,
   open:Object.values(j.open),trades:closed,unmatched:j.unmatched.filter(t=>t.time>=from&&t.time<=now),scorecard,
   errors:[...errors].sort((a,b)=>b[1]-a[1]).slice(0,3).map(([name,n])=>({name,n})),
   setups:scorecard.filter(a=>a.name.startsWith("Kurulum:")&&a.net>0).sort((a,b)=>b.net-a.net).slice(0,3)};
 }
 return {snapshot,apply,seed,observe,diagnose,report};
})();
if(typeof module!=="undefined")module.exports=TradeJournal;
