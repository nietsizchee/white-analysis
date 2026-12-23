"use strict";
const MultiStrategy = (()=>{
  const period=300000, fifteen=3*period;
  const avg=a=>a.reduce((s,v)=>s+v,0)/a.length;
  function ema(a,n){let v=avg(a.slice(0,n));for(const x of a.slice(n))v+=(x-v)*2/(n+1);return v;}
  function metrics(b,smoothing){
    const c=b.map(x=>x.close), last=b.at(-1), prev=b.at(-2);
    const rsi=(typeof module!=="undefined"?require("./engine.js"):WhiteAnalysis).rsi(c,c.length-1,smoothing);
    const e9=ema(c,9),e20=ema(c,20),priorE9=ema(c.slice(0,-1),9);
    const vol=avg(b.slice(-21,-1).map(x=>x.volume));
    return {last,prev,rsi,e9,e20,priorE9,trend:e9>e20&&last.close>e20,up:last.close>prev.close,
      relative:vol>0?last.volume/vol:0,breakout:last.close>Math.max(...b.slice(-13,-1).map(x=>x.high)),
      reclaim:prev.close<=priorE9&&last.close>e9&&last.close>prev.close};
  }
  function bars(rows,captured){
    if(!Array.isArray(rows)||rows.length!==96||!Number.isSafeInteger(captured))return null;
    const cutoff=Math.floor(captured/period)*period;
    const out=[];
    for(let i=0;i<rows.length;i++){
      const r=rows[i]; if(!Array.isArray(r)||r.length!==6||r[0]!==cutoff-(96-i)*period||r.slice(1).some(x=>!["number","string"].includes(typeof x)||String(x).trim()===""))return null;
      const [open,high,low,close,volume]=r.slice(1).map(Number);
      if(![open,high,low,close,volume].every(Number.isFinite)||low<=0||low>Math.min(open,close)||high<Math.max(open,close)||volume<0)return null;
      out.push({t:r[0],open,high,low,close,volume});
    }
    return out;
  }
  // Intraday adaptation: a resistance touch is not a confirmed close.
  function confirmation(q,f,hourly){
    const last=q.at(-1), prior=q.slice(-13,-1);
    const level=Math.max(...prior.map(x=>x.high));
    const touched=last.high>level||f.high>level;
    const confirmed=last.close>level&&f.close>level&&f.t>=last.t+fifteen;
    const failed=touched&&f.close<=level;
    const peaks=[];
    for(let i=1;i<q.length-2;i++){
      if(q[i].high>q[i-1].high&&q[i].high>q[i+1].high)peaks.push(i);
    }
    const right=peaks.at(-1);
    const left=peaks.findLast(i=>right-i>=4&&Math.abs(q[i].high-q[right].high)<=.015*(q[i].high+q[right].high)/2);
    const neck=left==null?null:Math.min(...q.slice(left+1,right).map(x=>x.low));
    const doubleTop=neck!=null&&f.t>=last.t+fifteen&&last.close<neck&&f.close<neck;
    return {level,confirmed,failed,doubleTop,neck,trend4h:!!hourly.upperTrend,
      blocked:failed||doubleTop,volumeRatio:last.volume/(avg(q.slice(-21,-1).map(x=>x.volume))||Infinity)};
  }
  function evaluate(hourly,rows,captured,smoothing="simple"){
    const b=bars(rows,captured);if(!b||!hourly||!(hourly.atr>0&&hourly.price>0))return null;
    const q=[];
    for(let i=0;i+2<b.length;i++){
      if(b[i].t%fifteen!==0)continue;
      const p=b.slice(i,i+3);
      q.push({t:p[0].t,open:p[0].open,high:Math.max(...p.map(x=>x.high)),low:Math.min(...p.map(x=>x.low)),close:p[2].close,volume:p.reduce((n,x)=>n+x.volume,0)});
    }
    if(q.length<30||q.at(-1).t!==Math.floor(captured/fifteen)*fifteen-fifteen)return null;
    const f=metrics(b,smoothing),m=metrics(q,smoothing),v=hourly.indicators;
    // The 2*ATR stop and 3*ATR target must cover estimated round-trip costs.
    const feasible=hourly.atr/hourly.price>=.002&&hourly.atr/hourly.price<=.065;
    const trend=Boolean(v.trend), macd=Boolean(v.macd), stable=!hourly.exit;
    const flags={
      classic:Boolean(hourly.entry),
      momentum:feasible&&stable&&trend&&macd&&m.trend&&m.rsi>=52&&m.rsi<=72&&f.trend&&f.up&&f.relative>=1.05,
      breakout:feasible&&stable&&(trend||hourly.upperTrend)&&m.breakout&&m.relative>=1.2&&m.rsi<=78&&f.up&&f.last.close>=m.e9,
      pullback:feasible&&stable&&trend&&m.trend&&m.rsi>=40&&m.rsi<=68&&f.reclaim&&f.rsi>=42&&f.rsi<=68&&f.relative>=.8
    };
    const names={classic:"Klasik 1s/4s",momentum:"Momentum 5d/15d/1s",breakout:"Kırılım 5d/15d/1s",pullback:"Geri çekilme 5d/15d/1s"};
    const chosen=Object.keys(flags).filter(k=>flags[k]);
    const score=[trend,hourly.upperTrend,macd,m.trend,f.trend,f.up,m.relative>=1.2,f.relative>=1.05].filter(Boolean).length;
    return {review:confirmation(q,f.last,hourly),flags,chosen,price:f.last.close,score:score+chosen.length*2,reasons:chosen.map(k=>names[k]),fiveClosed:f.last.t+period,fifteenClosed:m.last.t+fifteen,feasible};
  }
  return {evaluate,bars,confirmation};
})();
if(typeof module!=="undefined")module.exports=MultiStrategy;
