// Price snapshots from verified 5m archives. No network, orders or account storage.
const fs=require('node:fs');
const root=process.argv[2], {pairs,months}=JSON.parse(fs.readFileSync(root+'/manifest.json'));
const paths=['web/engine.js','web/technical.js','web/strategy-multi.js','web/risk.js','server/testnet-auto.mjs','server/paper-auto.mjs'];
const src=paths.map(p=>fs.readFileSync(p,'utf8')).join('\n');
const engine=new Function("module",'class ApiError extends Error{}\n'+src+'\nreturn {initial:multiPaperInitial,step:multiPaperStep}')(undefined);
const policies=[{legacy:true},{trail:true},{},{trail:true,smoothing:"wilder"}];
const results=[];
for(const month of months){
 const start=Date.parse(month+'-01T00:00Z');
 const inputs=pairs.map(symbol=>{
  const raw=JSON.parse(fs.readFileSync(root+'/'+symbol+'-'+month+'.json'));
  if(raw.length!==new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).getUTCDate()*288||
    raw.some((r,i)=>r[0]!==start+i*300000||r[6]!==r[0]+299999))throw Error('gap');
  const hours=[];
  for(let i=0;i<raw.length;i+=12){
   const a=raw.slice(i,i+12);
   hours.push([a[0][0],a[0][1],Math.max(...a.map(x=>x[2])),Math.min(...a.map(x=>x[3])),a[11][4],a.reduce((n,r)=>n+r[7],0)]);
  }
  return {symbol,raw,hours};
 });
 const net=.9995*.999;
 const runs=policies.map(policy=>({policy,state:engine.initial(),peak:100,dd:0,gain:0,loss:0,wins:0,trail:0}));
 let hold;
 for(let i=105;i<inputs[0].hours.length;i++){
  const at=i*12+1, time=start+at*300000;
  const markets=inputs.map(({symbol,raw,hours})=>{
   const rows=hours.slice(i-105,i);
   const fastRows=raw.slice(at-96,at).map(r=>[...r.slice(0,5),r[7]]);
   const price=raw[at][1];
   return {symbol,rows,fastRows,volume:rows.slice(-24).reduce((s,r)=>s+r[5],0),bid:price,ask:price};
  });
  const scan={capturedAt:time,quotedAt:time,universe:pairs.length,eligible:pairs.length,complete:true,
    excluded:{testnet:0,quality:0,volume:0,spread:0,missing:0},markets,multiFrame:true,
    breadth:markets.filter(m=>m.rows.at(-1)[4]>m.rows.at(-25)[4]).length/pairs.length};
  hold??=markets.map(m=>100/pairs.length/m.ask/1.0005/1.001);
  for(const r of runs){
   const s=r.state=engine.step(r.state,scan,time,r.policy);
   for(const o of s.orders){
    if(o.time!==time)break;
    if(o.side!=='SELL')continue;
    if(o.realized>0)r.wins++;
    if(o.reason==='İz süren stop')r.trail++;
    r.gain+=Math.max(o.realized,0);r.loss+=Math.max(-o.realized,0);
   }
   r.equity=s.cash+Object.entries(s.positions).reduce((v,[k,p])=>v+s.marks[k]*p.amount*net,0);
   r.peak=Math.max(r.peak,r.equity);r.dd=Math.max(r.dd,1-r.equity/r.peak);
   r.benchmark=hold.reduce((sum,q,k)=>sum+q*markets[k].bid*net,0)-100;
  }
 }
 const [before,after,fixed,wilder]=runs.map(r=>({returnPct:r.equity-100,drawdownPct:r.dd*100,closed:r.state.sells,
    open:Object.keys(r.state.positions).length,winPct:r.state.sells?100*r.wins/r.state.sells:null,
    factor:r.loss?r.gain/r.loss:null,fees:r.state.fees,trail:r.trail}));
 const result={month,before,after,fixed,wilder,buyHold:runs[0].benchmark};
 results.push(result);
 console.log(month,...[before,after,fixed,wilder].map(r=>[r.returnPct.toFixed(3),r.drawdownPct.toFixed(3),r.closed,r.trail]));
}
fs.writeFileSync('web/exit-study.json',JSON.stringify({active:"fixed",pairs,results},null,2));
