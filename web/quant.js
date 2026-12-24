"use strict";
// All times are UTC milliseconds. Strategy input is a contiguous series of CLOSED
// bars [openTime, open, high, low, close, baseVolume, quoteVolume].
const Quant = (() => {
  const hour=3600000, fee=.001, slip=.0005, net=(1-fee)*(1-slip), gross=(1+fee)*(1+slip);
  const defaults=Object.freeze({threshold:70,risk:.5,atr:2,reward:2,trail:1.5});
  function policy(input={}) {
    const p={...defaults,...input}, out={};
    for(const [field,min,max] of [["threshold",50,100],["risk",.5,1],["atr",1,4],["reward",2,6],["trail",1,4]]){
      const x=p[field];
      if(!Number.isFinite(x)||x<min||x>max||(field==="threshold"&&!Number.isInteger(x)))throw Error("Geçersiz risk parametresi");
      out[field]=x;
    }
    return out;
  }
  const sum=a=>a.reduce((s,v)=>s+v,0), mean=a=>sum(a)/a.length;
  function smooth(a,n,k=2/(n+1)){
    const out=new Array(a.length).fill(null);
    if(a.length<n)return out;
    let v=mean(a.slice(0,n));out[n-1]=v;
    for(let i=n;i<a.length;i++){v+=k*(a[i]-v);out[i]=v;}
    return out;
  }
  const wilder=(v,n=14)=>smooth(v,n,1/n);
  function compact(rows){
    return rows.map(r=>[r[0],...r.slice(1,6).map(Number),Number(r[r.length===12?7:6])]);
  }
  function valid(rows,end,step=hour){
    return Number.isSafeInteger(end)&&end%step===0&&Array.isArray(rows)&&rows.length>=200&&rows.every((r,i)=>
      Array.isArray(r)&&r.length===7&&r[0]===end-(rows.length-i)*step&&r[0]>=0&&
      r.every(Number.isFinite)&&r[3]>0&&r[3]<=Math.min(r[1],r[4])&&r[2]>=Math.max(r[1],r[4])&&
      r[5]>=0&&r[6]>=0);
  }
  function analyze(rows,end,step=hour){
    if(!valid(rows,end,step))return null;
    const c=rows.map(r=>r[4]),a=rows.at(-1),b=rows.at(-2),p=c.at(-1);
    const [e9,e21,e50,e200]=[9,21,50,200].map(n=>smooth(c,n).at(-1));
    const fast=smooth(c,12),slow=smooth(c,26);
    const m=slow.slice(25).map((v,i)=>fast[i+25]-v);
    const macd=m.at(-1)-smooth(m,9).at(-1);
    const up=[],down=[],tr=[],pos=[],neg=[];
    for(let i=1;i<rows.length;i++){
      const h=rows[i][2],l=rows[i][3],u=h-rows[i-1][2],d=rows[i-1][3]-l,x=c[i]-c[i-1];
      up.push(Math.max(0,x));down.push(Math.max(0,-x));
      tr.push(Math.max(h-l,Math.abs(h-c[i-1]),Math.abs(l-c[i-1])));
      pos.push(u>d&&u>0?u:0);neg.push(d>u&&d>0?d:0);
    }
    const g=wilder(up).at(-1),loss=wilder(down).at(-1),rsi=g+loss?100*g/(g+loss):50;
    const atrs=wilder(tr),atr=atrs.at(-1),plus=wilder(pos),minus=wilder(neg);
    const dx=plus.slice(13).map((v,i)=>100*Math.abs(v-minus[i+13])/(v+minus[i+13]||1));
    const adx=wilder(dx).at(-1);
    let upper,lower,bull=false;
    for(let i=14;i<rows.length;i++){
      const mid=(rows[i][2]+rows[i][3])/2,hi=mid+3*atrs[i-1],lo=mid-3*atrs[i-1];
      upper=upper==null||hi<upper||c[i-1]>upper?hi:upper;
      lower=lower==null||lo>lower||c[i-1]<lower?lo:lower;
      bull=bull?c[i]>=lower:c[i]>upper;
    }
    const band=c.slice(-20),mid=mean(band),sigma=Math.sqrt(mean(band.map(v=>(v-mid)**2)));
    const session=rows.filter(r=>Math.floor(r[0]/86400000)===Math.floor(a[0]/86400000));
    const vol=sum(session.map(r=>r[5])),vwap=vol>0?sum(session.map(r=>r[6]))/vol:null;
    const resistance=Math.max(...rows.slice(-21,-1).map(r=>r[2]));
    const support=Math.min(...rows.slice(-11,-1).map(r=>r[3]));
    const rising=smooth(c.slice(0,-1),9).at(-1)>smooth(c.slice(0,-1),21).at(-1);
    const bos=p>resistance&&rising,choch=!rising&&p>Math.max(...rows.slice(-11,-1).map(r=>r[2]));
    const fvg=a[3]>rows.at(-3)[2]&&b[4]>b[1];
    const engulf=p>a[1]&&b[4]<b[1]&&p>=b[1]&&a[1]<=b[4];
    const span=a[2]-a[3],wick=Math.min(p,a[1])-a[3];
    const pin=span>0&&wick>=.60*span&&p>=a[3]+.7*span&&Math.abs(p-a[1])<=.3*span;
    const checks=[
      [e9>e21,10,"EMA 9/21"],[e21>e50,8,"EMA 21/50"],[p>e200,10,"EMA 200"],
      [rsi>=48&&rsi<=72,10,"RSI"],[macd>0,10,"MACD"],[p>mid&&p<=mid+2*sigma,6,"Bollinger"],
      [atr/p>=.002&&atr/p<=.065,6,"ATR"],[adx>=20&&plus.at(-1)>minus.at(-1),10,"ADX"],
      [vwap!=null&&p>vwap,8,"VWAP"],[bull,8,"Supertrend"],
      [bos||choch,6,bos?"BOS":"CHoCH"],[fvg,4,"FVG"],[engulf||pin,4,engulf?"Yutan mum":"Pinbar"]
    ];
    const passed=checks.filter(r=>r[0]);
    const score=sum(passed.map(r=>r[1]));
    return {score,price:p,atr,ema:[e9,e21,e50,e200],macd,rsi,adx,vwap,bull,supertrend:bull?lower:upper,
      band:[mid-2*sigma,mid,mid+2*sigma],bos,choch,fvg,engulf,pin,support,resistance,
      ready:atr>0&&vwap>0&&a[5]>0&&atr/p>=.002&&atr/p<=.065,trend:e9>e21,
      exit:p<support||(!bull&&macd<0&&e9<e21),reasons:passed.map(r=>r[2]),end};
  }
  // Stop and targets use executable bids. R includes estimated liquidation costs.
  function plan(basis,atr,settings=defaults){
    const cfg=policy(settings),stop=basis-cfg.atr*atr,unit=basis-stop*net;
    if(!(stop>0&&atr>0&&Number.isFinite(unit)&&unit>0))throw Error("Geçersiz stop seviyesi");
    return {initialStop:stop,stop,unit,breakEven:basis/net,target:(basis+cfg.reward*unit)/net,
      final:(basis+(cfg.reward+1)*unit)/net,trail:cfg.trail,partial:false,peak:0,trailing:false};
  }
  function manage(position,bid,exit=false){
    if(!(Number.isFinite(bid)&&bid>0))throw Error("Geçersiz değerleme");
    const a={...position.protect};
    a.peak=Math.max(a.peak,bid);
    if(a.partial||a.peak*net>=position.basis+a.unit){
      a.trailing=true;
      a.stop=Math.max(a.stop,a.breakEven,a.peak-a.trail*position.atr);
    }
    position.protect=a;
    if(bid<=a.stop)return {fraction:1,reason:a.trailing?"İz süren stop":"ATR zarar durdur"};
    if(bid>=a.final)return {fraction:1,reason:"Son kâr hedefi"};
    if(exit)return {fraction:1,reason:"Trend veya destek kırılımı"};
    if(!a.partial&&bid>=a.target)return {fraction:.5,reason:"İlk kâr hedefi"};
    return null;
  }
  function size(equity,cash,ask,atr,settings,openRisk=0,cap=20){
    if(![equity,cash,ask,atr,openRisk,cap].every(Number.isFinite)||Math.min(equity,cash,ask,atr,cap)<=0||openRisk<0)return 0;
    const cfg=policy(settings),basis=ask*gross;
    if(basis<=cfg.atr*atr)return 0;
    const allowed=Math.min(equity*cfg.risk/100,equity*.03-openRisk);
    const budget=Math.min(20,cap,cash/(1+fee),allowed/plan(basis,atr,cfg).unit*ask*(1+slip));
    return budget>=5?Math.floor(budget*100)/100:0;
  }
  function metrics(points,orders=[]){
    // Count round trips, combining partial exits. Ignore unresolved fees and open trades.
    const pl=[],running=new Map();
    for(const o of [...orders].sort((a,b)=>a.time-b.time)){
      const k=o.symbol||"BTCUSDT";
      if(o.side==="BUY"){running.set(k,0);continue;}
      if(o.side!=="SELL"||!Number.isFinite(o.realized)||o.unpriced)continue;
      const result=(running.get(k)||0)+o.realized;
      if(o.partial){running.set(k,result);continue;}
      pl.push(result);running.delete(k);
    }
    const gain=sum(pl.filter(x=>x>0)),loss=-sum(pl.filter(x=>x<0));
    let peak=0,dd=0,last=null,returns=[];
    for(const point of points){
      const val=point.equity;
      if(!Number.isFinite(val)||val<0)continue;
      peak=Math.max(peak,val);if(peak)dd=Math.max(dd,1-val/peak);
      if(last?.equity>0&&point.time-last.time===hour)returns.push(val/last.equity-1);
      last=point;
    }
    const avg=mean(returns),std=Math.sqrt(sum(returns.map(x=>(x-avg)**2))/(returns.length-1));
    return {closed:pl.length,win:pl.length?100*pl.filter(x=>x>0).length/pl.length:null,
      factor:loss?gain/loss:null,dd:points.length>1&&peak?100*dd:null,
      sharpe:returns.length>=24&&std>0?avg/std*Math.sqrt(24*365):null};
  }
  // Hourly-only research model. Decisions at close, market fills at the next open.
  function backtest(rows,input=defaults,start=200,until=rows.length){
    const cfg=policy(input);
    if(!valid(rows,rows.at(-1)[0]+hour)||start<200||until>rows.length||until<=start)throw Error("Test için ardışık mumlar yetersiz.");
    let cash=100,pos=null,day=null,opening,locked=false,fees=0;
    const points=[{time:rows[start][0],equity:100}],orders=[];
    for(let i=start;i<until;i++){
      const [at,open,,,close]=rows[i],q=analyze(rows.slice(Math.max(0,i-240),i),at);
      const e=cash+(pos?.amount||0)*open*net;
      if(day!==Math.floor((at+10800000)/86400000)){
        day=Math.floor((at+10800000)/86400000);opening=points.at(-1).equity;locked=false;
      }
      locked||=e<=opening*.97;
      if(pos){
        const action=manage(pos,open,q.exit);
        if(action){
          const amount=pos.amount*action.fraction,price=open*(1-slip),commission=amount*price*fee;
          cash+=amount*price-commission;fees+=commission;
          orders.push({side:"SELL",price,amount,time:at,partial:action.fraction<1,reason:action.reason,realized:amount*(price-pos.basis)-commission});
          pos.amount-=amount;pos.protect.partial=true;
          if(!pos.amount)pos=null;
        }
      }else if(!locked&&q.ready&&!q.exit&&q.trend&&q.score>=cfg.threshold&&Math.abs(open/q.price-1)<.025){
        const budget=size(e,cash,open,q.atr,cfg);
        if(budget>=5){
          const price=open*(1+slip),amount=budget/price,basis=price*(1+fee);
          cash-=budget*(1+fee);fees+=budget*fee;
          pos={amount,atr:q.atr,basis,protect:plan(basis,q.atr,cfg)};
          orders.push({side:"BUY",price,amount,time:at,score:q.score});
        }
      }
      const equity=cash+(pos?.amount||0)*close*net;
      locked||=equity<=opening*.97;
      points.push({time:at+hour,equity});
    }
    return {points,orders,fees,...metrics(points,orders),equity:points.at(-1).equity,
      hold:100*rows[until-1][4]/rows[start][1]*net/gross};
  }
  return {defaults,policy,analyze,valid,compact,smooth,plan,manage,size,metrics,backtest,net,gross};
})();
if(typeof module!=="undefined")module.exports=Quant;
