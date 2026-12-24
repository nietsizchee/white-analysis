"use strict";
(()=>{
  const $=id=>document.getElementById(id),all=sel=>Array.from(document.querySelectorAll(sel));
  const L=window.LightweightCharts,github=location.hostname.endsWith(".github.io");
  const H=3600000,step={"5m":300000,"15m":900000,"1h":H,"4h":4*H,"1d":24*H};
  const pairs=["BTC","ETH","SOL","BNB","XRP","DOGE","ADA","AVAX","LINK","SUI"].map(x=>x+"USDT");
  const green="#33d3ad",red="#f35f77",stamp=t=>Math.floor(t/1000);
  const clock=t=>t?new Date(t).toLocaleTimeString("tr-TR",{timeZone:"Europe/Istanbul",hour12:false}):"—";
  const dateTime=t=>t?fullDate.format(t):"—";
  const name=s=>s?.replace(/USDT$/,"/USDT")||"—";
  const num=(x,n=2)=>Number.isFinite(x)?x.toLocaleString("tr-TR",{minimumFractionDigits:n,maximumFractionDigits:n}):"—";
  const precision=p=>p>=100?2:p>=1?3:Math.max(4,Math.min(12,3-Math.floor(Math.log10(p||1))));
  const price=x=>num(x,precision(x)),pct=x=>Number.isFinite(x)?(x>0?"+":"")+num(x)+"%":"—";
  const tone=x=>x<0?"down":x>0?"up":"";
  const el=(tag,text="",cls="")=>{const e=document.createElement(tag);e.className=cls;e.textContent=text;return e;};
  const svg=(tag,attrs)=>{const e=document.createElementNS("http://www.w3.org/2000/svg",tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,v);return e;};
  for(const i of all("[data-i]")){
    const node=svg("svg",{viewBox:"0 0 24 24",class:"icon",fill:"none",stroke:"currentColor","stroke-width":1.8,"stroke-linecap":"round","stroke-linejoin":"round","aria-hidden":"true"});
    for(const [tag,attrs] of WAicons[i.dataset.i])node.append(svg(tag,attrs));
    i.replaceWith(node);
  }
  function coin(s){
    const symbol=s.slice(0,-4),i=el("span","","coin");
    const bg={BTC:"#f79a19",ETH:"#617ce6",SOL:"#080c13",BNB:"#e6ac20",XRP:"#253243",DOGE:"#bd9c43",ADA:"#3268de",AVAX:"#e5414c",LINK:"#2862de",SUI:"#51aaf4"};
    i.style.background=bg[symbol]||"#395878";
    const paths={ETH:["M12 1 5 12 12 16 19 12Z","M5 13.5 12 23 19 13.5 12 18Z"],SOL:["M5 4H22L19 8H2Z","M2 10H19L22 14H5Z","M5 16H22L19 20H2Z"],BNB:["M12 1 19 8 16.5 10.5 12 6 7.5 10.5 5 8ZM12 23 5 16 7.5 13.5 12 18 16.5 13.5 19 16ZM1 12 4 9 7 12 4 15ZM9 12 12 9 15 12 12 15ZM17 12 20 9 23 12 20 15Z"],XRP:["M1 4H5L10 9Q12 11 14 9L19 4H23L16 11Q12 14.5 8 11ZM1 20H5L10 15Q12 13 14 15L19 20H23L16 13Q12 9.5 8 13Z"]};
    if(paths[symbol]){
      const n=svg("svg",{viewBox:"0 0 24 24"});
      paths[symbol].forEach((d,j)=>n.append(svg("path",{d,fill:symbol==="SOL"?["#3cf3b6","#53bedc","#aa67fa"][j]:"white"})));i.append(n);
    }else if(symbol==="ADA"){
      const n=svg("svg",{viewBox:"0 0 24 24"});
      for(let j=0;j<18;j++){const a=Math.PI*j/3+(j>=6?.5:0),r=j<6?4:j<12?8:11;n.append(svg("circle",{cx:12+r*Math.sin(a),cy:12+r*Math.cos(a),r:j<6?1.6:.92,fill:"white"}));}i.append(n);
    }else i.textContent=({BTC:"₿",DOGE:"Ð",LINK:"⬡",AVAX:"▲"})[symbol]||symbol[0];
    return i;
  }
  function cells(id,items){
    $(id).replaceChildren(...items.map(([k,v,c])=>{const a=el("div",k);a.append(el("b",v,c));return a;}));
  }
  let pair=pairs[0],frame="1h",ledger,cloud,status,quotes=new Map(),archive={},archiveEnd;
  let cfg=Quant.policy(),control,account=github?"model":"paper",editing=false,stopping=false;
  let q=null,bars=[],model,modelPair,modelRows,liveAt=0,source="",currentBook=null;
  function selectView(){
    const id=location.hash.slice(1)||"terminal";
    const view=id==="strategy"?"strategy":$(id)?.closest("[data-view]")?.dataset.view||"terminal";
    for(const v of all("[data-view]"))v.hidden=v.dataset.view!==view;
    for(const a of all(".navigation a")){
      if(a.hash==="#"+view)a.setAttribute("aria-current","page");
      else a.removeAttribute("aria-current");
    }
    if(id==="risk")$("risk").open=true;
    const nav=document.querySelector(".navigation a[aria-current]");
    nav.parentElement.scrollLeft=nav.offsetLeft-25;
    if(view==="backtest"&&archive[$("testPair").value])simulate();
    requestAnimationFrame(()=>{
      if(id===view)window.scrollTo(0,0);
      else $(id)?.scrollIntoView({block:"start"});
      if(view==="backtest"&&typeof renderCharts==="function")renderCharts();
      if(view==="terminal")drawCurve(true);
    });
  }
  window.addEventListener("hashchange",selectView);
  for(const [button,card] of [["expand","chartBlock"],["seeLog","logList"]]){
    $(button).onclick=()=>{
      const open=$(card).closest(".block").classList.toggle("full");
      if(button==="seeLog")$(button).firstChild.nodeValue=open?"Küçült ":"Tüm kayıtlar ";
    };
  }
  document.addEventListener("keydown",e=>{if(e.key==="Escape"){if($("chartBlock").classList.contains("full"))$("expand").click();if($("logList").closest(".full"))$("seeLog").click();}});
  const shared={
    autoSize:true,layout:{background:{type:"solid",color:"#101722"},textColor:"#8798b1",fontSize:11,fontFamily:"Arial, sans-serif"},
    rightPriceScale:{borderVisible:false,scaleMargins:{top:.09,bottom:.21}},
    grid:{vertLines:{color:"#1c2736"},horzLines:{color:"#1f2a39"}},
    localization:{locale:"tr-TR",timeFormatter:t=>dateTime(t*1000)},
    timeScale:{borderColor:"#243042",timeVisible:true,secondsVisible:false,rightOffset:5,
      tickMarkFormatter:(t,type)=>type>=3?clock(t*1000).slice(0,5):new Date(t*1000).toLocaleDateString("tr-TR",{timeZone:"Europe/Istanbul",day:"numeric",month:"short"})},
    crosshair:{mode:L.CrosshairMode.Normal,vertLine:{color:"#64748b"},horzLine:{color:"#64748b"}}
  };
  const chart=L.createChart($("candles"),shared);
  const candles=chart.addSeries(L.CandlestickSeries,{upColor:green,downColor:red,wickUpColor:green,wickDownColor:red,borderVisible:false,priceLineStyle:2});
  const marks=L.createSeriesMarkers(candles,[]);
  const volume=chart.addSeries(L.HistogramSeries,{priceScaleId:"vol",priceFormat:{type:"volume"},lastValueVisible:false,priceLineVisible:false});
  volume.priceScale().applyOptions({scaleMargins:{top:.84,bottom:0}});
  const ma=[9,21,50,200].map((n,i)=>{
    const color=["#f6bd55","#a48bfa","#55a7fa","#f28bae"][i],btn=el("button","EMA "+n);
    btn.setAttribute("aria-pressed","true");btn.style.color=color;$("maKeys").append(btn);
    const line=chart.addSeries(L.LineSeries,{color,lineWidth:1,lastValueVisible:false,priceLineVisible:false,crosshairMarkerVisible:false});
    btn.onclick=()=>{const on=btn.getAttribute("aria-pressed")!=="true";btn.setAttribute("aria-pressed",on);line.applyOptions({visible:on});};
    return {n,line};
  });
  const curve=L.createChart($("curve"),{...shared,handleScroll:false,handleScale:false,
    rightPriceScale:{borderVisible:false,scaleMargins:{top:.14,bottom:.12}},grid:{horzLines:{color:"#1f2a39"},vertLines:{visible:false}},
    timeScale:{...shared.timeScale,rightOffset:0,borderVisible:false}});
  const area=curve.addSeries(L.AreaSeries,{lineWidth:2,lineColor:green,topColor:"#25dcb745",bottomColor:"#21dbb300",lastValueVisible:false,priceLineVisible:false});
  const candle=r=>({time:stamp(r[0]),open:r[1],high:r[2],low:r[3],close:r[4]});
  const vol=r=>({time:stamp(r[0]),value:r[5],color:r[4]>=r[1]?"#239c895e":"#da4b655e"});
  function readout(r){
    $("candleQuote").textContent=r?[["A",r.open],["Y",r.high],["D",r.low],["K",r.close]].map(([k,v])=>k+" "+price(v)).join("    ·    "):"";
  }
  chart.subscribeCrosshairMove(p=>readout(p.seriesData?.get(candles)||(bars.length?candle(bars.at(-1)):null)));
  function markers(){
    const orders=account==="model"?(modelPair===pair?model?.orders:[]):account==="btc"&&pair==="BTCUSDT"?cloud?.state.trades:ledger?.orders.filter(o=>o.symbol===pair);
    const times=new Set(bars.map(b=>b[0]));
    const selected=(orders||[]).map(o=>({...o,t:Math.floor(o.time/step[frame])*step[frame]})).filter(o=>times.has(o.t)).sort((a,b)=>a.t-b.t);
    marks.setMarkers(selected.map(o=>({time:stamp(o.t),position:o.side==="BUY"?"belowBar":"aboveBar",color:o.side==="BUY"?green:red,
      shape:o.side==="BUY"?"arrowUp":"arrowDown",text:(account==="model"?"Test ":"")+(o.side==="BUY"?"Al":"Sat")})));
  }
  function refreshScore(){
    $("factorTitle").textContent=name(pair)+" · "+$("frames").querySelector('[aria-pressed=true]').textContent+" · "+(q?q.score+"/100":"Yetersiz veri");
    $("scoreTag").textContent=q?"Güven skoru "+q.score+"/100 · Eşik "+cfg.threshold:"Kapanış verisi bekleniyor";
    $("factorWhy").textContent=q?dateTime(q.end)+" TSİ · "+(q.reasons.join(" · ")||"Onay yok")+(q.exit?" · Çıkış koşulu":""):"";
    cells("factorData",q?[...q.ema.map((x,i)=>["EMA "+ma[i].n,price(x)]),["RSI 14",num(q.rsi,1)],["ADX 14",num(q.adx,1)],
      ["ATR 14",price(q.atr)],["MACD farkı",num(q.macd,precision(q.price)+1)],["VWAP · UTC",price(q.vwap)],["Supertrend",price(q.supertrend)],
      ["Bollinger",q.band.map(x=>price(x)).join(" / ")],["Destek / direnç",price(q.support)+" / "+price(q.resistance)],
      ...["bos","choch","fvg","engulf","pin"].map((k,i)=>[["BOS","CHoCH","FVG","Yutan mum","Pinbar"][i],q[k]?"Var":"Yok",q[k]?"up":""])]:[]);
  }
  function drawBars(series,closed,reset){
    bars=series;
    const last=series.at(-1),digits=precision(last?.[4]);
    candles.applyOptions({priceFormat:{type:"price",precision:digits,minMove:10**(-digits)}});
    candles.setData(series.map(candle));volume.setData(series.map(vol));
    const prices=series.map(v=>v[4]);
    for(const {n,line} of ma){
      const data=Quant.smooth(prices,n);
      line.setData(data.flatMap((v,i)=>v==null?[]:[{time:stamp(series[i][0]),value:v}]));
    }
    q=closed.length?Quant.analyze(closed.slice(-240),closed.at(-1)[0]+step[frame],step[frame]):null;
    if(reset&&series.length)chart.timeScale().setVisibleLogicalRange({from:series.length-(innerWidth<600?52:104),to:series.length+4});
    readout(last?candle(last):null);
    refreshScore();markers();renderLog();displayPrice();
  }
  function displayPrice(){
    const fresh=liveAt&&Date.now()-liveAt<25000,quote=quotes.get(pair),market=quote&&Math.abs(quote.timestamp-Date.now())<30000?quote:null;
    const last=market&&market.timestamp>=liveAt?market.last:bars.at(-1)?.[4]??market?.last,rows=archive[pair],variation=market?.change??(rows&&frame==="1h"&&bars.length?(bars.at(-1)[4]/bars.at(-25)?.[4]-1)*100:null);
    $("px").textContent=price(last);$("chg").textContent=pct(variation);$("chg").className=tone(variation);$("chg").hidden=!Number.isFinite(variation);
    $("source").textContent=fresh?"Canlı · "+source+" · "+clock(liveAt):liveAt?"Gecikmeli · "+dateTime(liveAt):
      bars.length?"Arşiv · "+dateTime(bars.at(-1)[0]+step[frame]):"Veri bekleniyor";
    $("source").className="source "+(fresh?"up":liveAt?"caution":"");
  }
  let version=0,ws,retryTimer,pollAt=0,busy=0,retries=0,streamAt=0,started=0;
  async function readBars(id,reset){
    if(busy===id||id!==version)return;
    busy=id;pollAt=Date.now()+20000;
    const start=performance.now(),period=step[frame],sym=pair,f=frame;
    try{
      let at,rows,channel="Spot";
      try{
        at=await SpotExchange.time();rows=await SpotExchange.rows(sym,f,480);
      }catch(e){
        if(github||e.retryAt||e.httpStatus===451||e.httpStatus===429||e.httpStatus===418)throw e;
        const data=await get("market/series?symbol="+encodeURIComponent(sym)+"&interval="+f);
        at=data.at;rows=data.rows;channel="Sunucu";
      }
      if(id!==version||Math.abs(Date.now()-at)>22000)return;
      const closed=Quant.compact(WhiteAnalysis.closedRows(rows,at,period));
      const series=Quant.compact(rows);
      if(series.length<2||series.some(r=>!r.every(Number.isFinite)||r[3]<=0||r[2]<Math.max(r[1],r[4])||r[3]>Math.min(r[1],r[4])||r[5]<0))throw Error();
      // A slower snapshot must never roll a newer socket update back.
      if(streamAt>start&&bars.length&&series.at(-1)[0]===bars.at(-1)[0])series[series.length-1]=bars.at(-1);
      if(streamAt>start&&bars.length&&series.at(-1)[0]<bars.at(-1)[0])return;
      liveAt=Date.now();source=channel;
      if(github)$("latency").textContent=Math.round(performance.now()-start)+" ms";
      if(f==="1h"&&closed.length>=240){archive[sym]=closed;renderWatch();if(account==="model"&&(modelPair!==sym||modelRows?.at(-1)[0]!==closed.at(-1)[0]))runModel();}
      drawBars(series,closed,reset||!bars.length);
    }catch(e){
      if(id===version){pollAt=Math.max(Date.now()+25000,e.retryAt||0);displayPrice();}
    }finally{if(busy===id)busy=0;}
  }
  function connect(id){
    if(document.hidden||id!==version||ws)return;
    const sock=ws=new WebSocket("wss://data-stream.binance.vision/ws/"+encodeURIComponent(pair.toLowerCase())+"@kline_"+frame);
    started=Date.now();
    sock.onmessage=e=>{
      if(id!==version||sock!==ws)return;
      let d;try{d=JSON.parse(e.data);}catch{return;}
      const k=d.k,h=step[frame];
      if(!k||k.s!==pair||k.i!==frame||!Number.isSafeInteger(d.E)||Math.abs(d.E-Date.now())>15000||
         !Number.isSafeInteger(k.t)||k.t%h||k.T!==k.t+h-1||k.t>d.E||d.E>k.T+15000||!bars.length)return;
      const r=[k.t,+k.o,+k.h,+k.l,+k.c,+k.v,+k.q],prev=bars.at(-1)[0];
      if(!r.every(Number.isFinite)||r[3]<=0||r[2]<Math.max(r[1],r[4])||r[3]>Math.min(r[1],r[4])||r[5]<0||r[6]<0||r[0]<prev)return;
      if(r[0]>prev+h){readBars(id,false);return;}
      if(r[0]===prev)bars.pop();
      bars.push(r);if(bars.length>500)bars.shift();
      liveAt=Date.now();streamAt=performance.now();source="Spot";retries=0;
      candles.update(candle(r));volume.update(vol(r));
      for(const {n,line} of ma){
        const value=Quant.smooth(bars.map(a=>a[4]),n).at(-1);
        if(value!=null)line.update({time:stamp(r[0]),value});
      }
      if(k.x&&d.E>=k.T){readBars(id,false);pollAt=Date.now()+3000;}
      if(prev<r[0]){
        markers();pollAt=Date.now()+1000;
        // Require the REST close before updating the decision panel after rollover.
        if(q?.end!==r[0]){q=null;refreshScore();renderLog();}
      }
      readout(candle(r));displayPrice();
    };
    sock.onclose=()=>{if(ws===sock){ws=null;retryTimer=setTimeout(()=>connect(id),Math.min(60000,1500*2**Math.min(6,retries++)));}};
    sock.onerror=()=>sock.close();
  }
  function disconnect(){clearTimeout(retryTimer);const old=ws;ws=null;old?.close();}
  function choose(sym,period=frame){
    if(!/^[\p{Lu}\p{Lo}0-9]{1,30}USDT$/u.test(sym)||!Object.hasOwn(step,period))return;
    pair=sym;frame=period;disconnect();liveAt=streamAt=0;source="";const id=++version;
    if(!Array.from($("ticker").options).some(o=>o.value===pair))$("ticker").add(new Option(name(pair),pair));
    $("ticker").value=pair;$("ticker").style.setProperty("--tw",Math.max(112,26+name(pair).length*11)+"px");
    $("tokenIcon").replaceChildren(coin(pair));
    all("[data-frame]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.frame===frame)));
    const initial=frame==="1h"?(archive[pair]||[]):[];
    drawBars(initial,initial,true);renderWatch();
    if(account==="model")runModel();
    readBars(id,true);connect(id);
  }
  window.waChart=sym=>{location.hash="terminal";choose(sym,"1h");window.scrollTo(0,0);};
  for(const sym of pairs)for(const id of ["ticker","testPair"])$(id).add(new Option(name(sym),sym));
  $("ticker").onchange=e=>choose(e.target.value);
  for(const button of all("[data-frame]"))button.onclick=()=>choose(pair,button.dataset.frame);
  function spark(values,color){
    const n=svg("svg",{class:"spark",viewBox:"0 0 92 30",preserveAspectRatio:"none","aria-hidden":"true"});
    if(values.length>1){
      const lo=Math.min(...values),span=Math.max(...values)-lo||1;
      const points=values.map((x,i)=>(1+i*90/(values.length-1)).toFixed(1)+","+(27-(x-lo)*24/span).toFixed(1)).join(" ");
      n.append(svg("polygon",{points:"1,30 "+points+" 91,30",fill:color,opacity:.08}),svg("polyline",{points,stroke:color,fill:"none","stroke-width":1.55,"stroke-linejoin":"round"}));
    }
    return n;
  }
  const watchers=pairs.slice(0,7).map(sym=>{
    const btn=el("button","","watchGrid watchRow"),s=el("span","","flex"),v=el("span"),graph=el("span"),delta=el("span");
    s.append(coin(sym),el("b",sym.slice(0,-4)));btn.append(s,v,graph,delta);btn.onclick=()=>choose(sym);$("watchlist").append(btn);
    return {sym,btn,v,graph,delta};
  });
  function renderWatch(){
    for(const {sym,btn,v,graph,delta} of watchers){
      const spot=quotes.get(sym),live=spot&&Math.abs(spot.timestamp-Date.now())<30000?spot:null;
      const rows=archive[sym],values=rows?.slice(-25).map(r=>r[4])||[],last=live?.last??values.at(-1);
      if(live)values.push(last);
      const change=live?.change??(values.length>1?(last/values[0]-1)*100:null);
      v.textContent=price(last);delta.textContent=pct(change);delta.className="delta "+tone(change);
      btn.classList.toggle("chosen",sym===pair);
      btn.title=(live?"Spot · "+clock(live.timestamp):"Arşiv · "+dateTime(rows?.at(-1)?.[0]+H))+" TSİ";
      graph.replaceChildren(spark(values,change<0?red:green));
    }
    const active=watchers.filter(w=>Math.abs((quotes.get(w.sym)?.timestamp||0)-Date.now())<30000).length;
    document.querySelector(".headRow span:nth-child(3)").textContent=active===7?"24 sa.":active?"Kısmi":"Arşiv";
  }
  window.addEventListener("wa-market",e=>{quotes=e.detail;renderWatch();displayPrice();});
  const outcomes={history:"Geçmiş eksik",quality:"Veri / ATR",score:"Eşik altı",setup:"Teyit yok",exit:"Çıkış koşulu",holding:"Pozisyon açık",missing:"Kısa mum eksik",candidate:"Aday",bought:"Sanal alış",sold:"Sanal satış",soldThisScan:"Satıldı",riskBudget:"Risk limiti",marketRisk:"Piyasa riski",dailyLoss:"Günlük sınır",liquidity:"Likidite",priceMoved:"Fiyat sapması",positionLimit:"Pozisyon sınırı",cashLimit:"Nakit sınırı",correlation:"Korelasyon",cost:"Maliyet"};
  let lastLog="";
  function renderLog(){
    const list=[],displayFrame=$("frames").querySelector('[aria-pressed=true]').textContent;
    if(q)list.push([q.end,pair,displayFrame+" · EMA "+(q.trend?"pozitif":"negatif")+" · RSI "+num(q.rsi,1)+(q.fvg?" · FVG":""),q.score+"/100",q.score>=cfg.threshold?"up":"caution"]);
    if(account==="model"){
      for(const o of [...(model?.orders||[])].reverse())list.push([o.time,modelPair,"Test · "+(o.reason||"Skor "+o.score+"/100")+" · "+price(o.price),o.side==="BUY"?"Test alış":"Test satış",o.side==="BUY"?"up":"down"]);
    }else if(account==="btc"&&cloud){
      if(ledger?.scan)list.push([ledger.lastSuccess,"Spot",ledger.scan.evaluated+" parite · "+ledger.scan.signals+" sinyal","Tarama",""]);
      if(ledger?.decisions?.length)for(const d of ledger.decisions.slice(0,5))list.push([d.time,d.symbol,d.score+"/100 · "+d.reasons.join(" · "),outcomes[d.outcome]||"Bekle",d.outcome==="bought"?"up":""]);
      else if(ledger?.orders)for(const o of ledger.orders.slice(0,5))list.push([o.time,o.symbol,o.reason||price(o.price),sides[o.side],o.side==="BUY"?"up":"down"]);
      const a=cloud.state.analysis;
      if(a)list.push([a.end,"BTCUSDT",a.reasons.join(" · ")+" · "+a.score+"/100",a.outcome,""]);
      for(const o of cloud.state.trades)list.push([o.time,"BTCUSDT",o.reason||price(o.price),sides[o.side],o.side==="BUY"?"up":"down"]);
    }else if(ledger){
      if(ledger.failure)list.push([ledger.failure.time,"Spot",ledger.failure.reason,"Hata","down"]);
      if(ledger.scan)list.push([ledger.lastSuccess,"Spot",ledger.scan.evaluated+" çift analiz edildi · "+ledger.scan.signals+" sinyal","Tarama",""]);
      for(const d of ledger.decisions||[])list.push([d.time,d.symbol,(d.score??"—")+"/100 · "+(d.reasons.join(" · ")||"Teyit yok"),outcomes[d.outcome]||"Bekle",d.outcome==="bought"?"up":d.outcome==="sold"?"down":""]);
      for(const o of ledger.orders)list.push([o.time,o.symbol,(o.reason||"İşlem")+" · "+price(o.price),sides[o.side],o.side==="BUY"?"up":"down"]);
    }
    if(!list.length)list.push([null,"Sistem","Doğrulanmış veri bekleniyor","Bekle",""]);
    const key=JSON.stringify(list);
    if(lastLog!==key){
      lastLog=key;
      $("logList").replaceChildren(...list.map(([t,s,desc,msg,c])=>{
        const r=el("div","","logRow");r.title=dateTime(t)+" TSİ";
        r.append(el("time",clock(t)),el("b",name(s)),el("span",desc),el("strong",msg,c));return r;
      }));
    }
    $("logKind").textContent=account==="model"?"Grafik ve geçmiş test":account==="btc"?"BTC ve çoklu Spot":"Grafik ve çoklu Spot";
  }
  function runModel(){
    modelRows=archive[pair];modelPair=pair;
    model=modelRows?.length>200?Quant.backtest(modelRows,cfg):null;
    drawCurve(true);markers();renderLog();
  }
  let curveKey="";
  function drawCurve(force=false){
    let balance,points=[],orders=[],label="Kayıt bekleniyor",start=100,actualHistory=true;
    if(account==="model"&&model){
      balance=model.equity;points=model.points;orders=model.orders;
      label=name(modelPair)+" · "+dateTime(points.at(-1).time);
    }else if(account==="paper"&&ledger){
      balance=ledger.equity;orders=ledger.orders;points=(ledger.history||[]).slice();
      label=ledger.positions.length?(ledger.fresh===ledger.positions.length?"Canlı · "+clock(ledger.latest):"Son değerleme"):"Nakit";
      if(points.length<2){
        actualHistory=false;
        label+=" · Eğri için iki tarama gerekli";
      }
      if(Number.isFinite(balance)&&ledger.latest>points.at(-1)?.time&&ledger.fresh===ledger.positions.length)points.push({time:ledger.latest,equity:balance});
    }else if(account==="btc"&&cloud){
      const s=cloud.state;
      points=s.history||[];orders=s.trades;balance=points.at(-1)?.equity??s.cash;label="BTC · "+dateTime(s.last? s.last+H:0);
      if(s.quantity>0&&currentBook&&Math.abs(currentBook.at-Date.now())<15000){
        balance=s.cash+currentBook.bid*s.quantity*Quant.net;label="Canlı · "+clock(currentBook.at);
      }
    }
    $("capital").textContent=num(balance);$("netChange").textContent=pct(balance-start);$("netChange").className=tone(balance-start);
    $("equityNote").textContent=label;
    const k=[account,points.length,points.at(-1)?.equity,orders.length].join("/");
    if(!force&&k===curveKey)return;
    curveKey=k;
    const m=Quant.metrics(actualHistory?points:[],orders);
    const distinct=new Map(points.filter(p=>Number.isFinite(p.equity)&&Number.isFinite(p.time)).map(p=>[stamp(p.time),p.equity]));
    area.setData([...distinct].sort(([a],[b])=>a-b).map(([time,value])=>({time,value})));
    curve.timeScale().fitContent();
    cells("performanceCards",[["Başarı oranı",m.win==null?"—":num(m.win,1)+"%"],["Kâr faktörü",num(m.factor)],["Sharpe",num(m.sharpe)],["Azami düşüş",m.dd==null?"—":num(m.dd)+"%",m.dd>0?"down":""]]);
  }
  let chosen=false;
  function useAccount(next){
    account=next;$("account").value=next;
    if(next==="model")runModel();else{drawCurve(true);renderLog();markers();}
  }
  if(github){
    $("account").replaceChildren(new Option("Geçmiş test","model"));
    $("account").disabled=true;
    const link=el("a","Özel panel ↗","tag modeTag");link.href=fallbackSite;
    document.querySelector(".modeTag").replaceWith(link);
    $("halt").title="Yalnız bu tarayıcıdaki yerel simülasyonu durdurur. Sunucu denetimi özel paneldedir.";
    $("halt").querySelector("span").textContent="Yereli durdur";
  }
  $("account").onchange=e=>{chosen=true;useAccount(e.target.value);};
  function automatic(){
    if(!chosen&&!github&&cloud&&ledger){
      const pick=ledger.history?.length>=2?"paper":cloud.state.history?.length>=2?"btc":ledger.orders.length?"paper":"model";
      if(account!==pick)useAccount(pick);
    }
  }
  window.addEventListener("wa-paper",e=>{
    const changed=ledger?.revision!==e.detail.revision;
    ledger=e.detail;automatic();
    if(account==="btc"&&changed)renderLog();
    if(account==="paper"){
      drawCurve(changed);if(changed){markers();renderLog();}
    }
  });
  function simulate(){
    const sym=$("testPair").value,rows=archive[sym],range=$("testRange").value;
    if(!rows?.length){$("testInfo").textContent="Tarihsel veri alınamadı.";return;}
    const split=Math.floor((200+rows.length)/2),a=range==="late"?split:200,b=range==="early"?split:rows.length;
    try{
      const m=Quant.backtest(rows,cfg,a,b);
      cells("testStats",[["Net getiri",pct(m.equity-100),tone(m.equity-100)],["Al ve tut",pct(m.hold-100)],["Kapanan işlem",m.closed],["İşlem ücretleri",num(m.fees,4)],["Azami düşüş",num(m.dd)+"%"],["Kâr faktörü",num(m.factor)],["Başarı oranı",m.win==null?"—":num(m.win,1)+"%"],["Sharpe",num(m.sharpe)]]);
      $("testInfo").textContent=dateTime(rows[a][0])+" – "+dateTime(rows[b-1][0]+H)+" TSİ · "+(b-a)+" saat · Skor eşiği "+cfg.threshold+" · 100 USDT · Tek parite, saatlik puan ve trend. Makas ve çoklu tarama filtreleri dahil değildir. Sharpe saatlik getirilerle yıllıklandırılır. Kısa örneklem gelecekteki performansı göstermez.";
      $("testFills").replaceChildren(...(m.orders.length?[...m.orders].reverse().map(o=>{
        const tr=el("tr");for(const v of [dateTime(o.time),sides[o.side],price(o.price),num(o.amount,7),o.reason||o.score+"/100",num(o.realized,4)])tr.append(el("td",v));return tr;
      }):[(()=>{const tr=el("tr"),td=el("td","Bu aralıkta işlem koşulları oluşmadı.");td.colSpan=6;tr.append(td);return tr;})()]));
    }catch{$("testInfo").textContent="Mum geçmişi doğrulanamadı.";}
  }
  $("tester").onsubmit=e=>{e.preventDefault();simulate();};
  $("testPair").onchange=$("testRange").onchange=simulate;
  function fillForm(p){for(const key of Object.keys(Quant.defaults))$("policy").elements.namedItem(key).value=p[key];}
  function applyConfig(settings){
    const changed=JSON.stringify(cfg)!==JSON.stringify(settings);
    cfg=Quant.policy(settings);window.waPolicy=cfg;
    if(!editing)fillForm(cfg);
    if(changed){refreshScore();if(account==="model")runModel();if(!$("backtest").hidden)simulate();}
  }
  async function get(path,body){
    const response=await fetch("./api/"+path,{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(12000),
      ...(body?{method:"POST",headers:{"Content-Type":"application/json","X-WA-Action":"1"},body:JSON.stringify(body)}:{})});
    if(!response.headers.get("content-type")?.includes("application/json"))throw Error("Özel panel oturumu doğrulanamadı.");
    const data=await response.json();if(!response.ok)throw Error(data.error||"Sunucu bağlantısı yok.");
    return data;
  }
  const stopKey="wa.terminal.halt",settingsKey="wa.simulation.cfg";
  let op=0,lastGood=0,localHold=false;
  function blocked(on,confirmed){
    window.waBlocked=on;
    if(on){
      stopWatch();window.dispatchEvent(new Event("wa-stop"));
      $("notice").hidden=false;
      $("notice").textContent=confirmed?(github?"Bu tarayıcıdaki yerel simülasyon durdu. Özel sunucu bağımsızdır.":"Acil durdurma etkin. Yeni alış ve satışlar durdu. Önceden iletilen emirler geri alınmaz."):"Yerel işlemler durdu. Sunucunun durduğu doğrulanamadı.";
    }else $("notice").hidden=true;
    $("halt").classList.toggle("resume",on&&confirmed);
    $("halt").querySelector("span").textContent=on&&confirmed?"Devam et":github?"Yereli durdur":"Acil durdur";
    for(const id of ["cloud-run","testnet-auto-start","watch"])$(id).disabled=on;
  }
  function healthUI(h){
    status=h;control=h.control;lastGood=Date.now();
    const stop=control.halted;
    if(stop)localHold=false;
    if(!stopping)blocked(stop||localHold,!localHold);
    if(!editing)applyConfig(control.settings);
    $("botText").textContent=stop?"Bot durdu":h.degraded?"Gecikme":h.paper.enabled?"Bot aktif":"Çoklu kapalı";
    $("bot").className="indicator "+(stop?"down":h.degraded?"caution":h.paper.enabled?"up":"");
    $("lastScan").textContent=clock(h.paper.lastSuccess||h.cloud.lastSuccess);
    $("lastScan").title=dateTime(h.paper.lastSuccess||h.cloud.lastSuccess)+" TSİ";
    const titles={cloud:"BTC bulut",paper:"Çoklu Spot",testnet:"Testnet sunucusu"};
    cells("healthCards",Object.entries(titles).map(([k,title])=>[title,!h[k].enabled?"Kapalı":h[k].stale||h[k].failure?"Kontrol gerekli":"Güncel",!h[k].enabled?"":h[k].stale||h[k].failure?"caution":"up"]));
    $("healthInfo").textContent=Object.entries(titles).map(([k,title])=>{
      const v=h[k];return title+" · Son başarılı kontrol "+dateTime(v.lastSuccess)+" · Son kapanış "+dateTime(v.lastCandle)+" · Veri yaşı "+(v.delayMs==null?"—":Math.floor(v.delayMs/60000)+" dk")+(v.failure?" · Son hata "+dateTime(v.failure.time)+" "+v.failure.reason:"");
    }).concat(["Planlanan kontrol "+dateTime(h.nextRun)+" TSİ · Bekleyen sunucu emri "+(h.pending?"var":"yok")+(h.deviceSelected?" · Cihaz modu seçili":"")]).join("\n");
    $("eventLog").textContent=control.events.map(e=>dateTime(e.time)+" · "+({halt:"Acil durdurma",resume:"Yeniden çalıştırma",settings:"Risk ayarları değişti"})[e.action]).join("\n");
  }
  async function health(){
    if(github){
      $("botText").textContent=window.waBlocked?"Yerel durdu":"Yerel mod";
      $("bot").className="indicator "+(window.waBlocked?"down":"up");
      $("healthInfo").textContent="GitHub Pages piyasa verilerini ve yerel testleri gösterir. Sunucu, hesaplar, API kasası ve genel durdurma yalnız özel panelden yönetilir.";
      $("lastScan").parentElement.style.display="none";
      return;
    }
    if(stopping)return;
    const id=++op,start=performance.now();
    try{
      const h=await get("health");if(id!==op)return;
      $("latency").textContent=Math.round(performance.now()-start)+" ms";healthUI(h);
      if(!cloud||cloud.state.last!==h.cloud.lastCandle-H){
        cloud=await get("cloud");automatic();
        if(account==="btc"){drawCurve(true);renderLog();markers();}
        $("cloud-check").click();
      }
    }catch{
      if(id!==op)return;
      $("latency").textContent="—";$("botText").textContent="Bağlantı yok";$("bot").className="indicator caution";
      $("healthInfo").textContent="Sunucu durumu doğrulanamadı. Yeniden bağlanılıyor.";
      if(Date.now()-lastGood>45000)window.waBlocked=true;
    }
  }
  $("checkHealth").onclick=health;
  $("halt").onclick=async()=>{
    if(stopping)return;
    const halt=!$("halt").classList.contains("resume");
    if(!halt&&!confirm(github?"Yerel izlemeye izin verilsin mi?":"Etkin hesapların otomatik işlem yapmasına yeniden izin verilsin mi?"))return;
    stopping=true;++op;$("halt").disabled=true;
    if(halt){localHold=true;blocked(true,false);try{localStorage.setItem(stopKey,"1");}catch{}}
    try{
      if(!github)control=await get("control",{action:halt?"halt":"resume",revision:control?.revision});
      if(!github&&control.halted!==halt)throw Error("Durdurma doğrulanamadı.");
      localHold=false;blocked(halt,true);try{localStorage.setItem(stopKey,halt?"1":"0");}catch{}
    }catch(e){$("notice").hidden=false;$("notice").textContent="Sunucu komutu doğrulanamadı. "+e.message;}
    finally{stopping=false;$("halt").disabled=false;health();}
  };
  window.addEventListener("storage",e=>{if(e.key===stopKey){if(e.newValue==="1"||github)blocked(e.newValue==="1",github);health();}});
  $("policy").oninput=()=>{editing=true;$("policyResult").textContent="Kaydedilmemiş ayarlar";};
  $("defaults").onclick=()=>{editing=true;fillForm(Quant.defaults);$("policyResult").textContent="Kaydettiğinde geçerli olur.";};
  $("policy").onsubmit=async e=>{
    e.preventDefault();$("savePolicy").disabled=true;
    try{
      const settings=Quant.policy(Object.fromEntries([...new FormData(e.target)].map(([k,v])=>[k,Number(v)])));
      if(github)localStorage.setItem(settingsKey,JSON.stringify(settings));
      else{++op;control=await get("control",{action:"settings",settings,revision:control?.revision});}
      editing=false;applyConfig(settings);$("policyResult").textContent=github?"Bu cihazdaki test için kaydedildi.":"Özel panelde kaydedildi.";
    }catch(error){$("policyResult").textContent=error.message;health();}
    finally{$("savePolicy").disabled=false;}
  };
  $("policyResult").textContent=github?"Ayarlar yalnızca yerel testi etkiler.":"Sunucudaki yeni işlemler için geçerlidir.";
  try{if(github){applyConfig(Quant.policy(JSON.parse(localStorage.getItem(settingsKey)||"{}")));blocked(localStorage.getItem(stopKey)==="1",true);}}catch{}
  if(!github)window.waBlocked=true;
  applyConfig(cfg);health();selectView();
  async function bootstrap(){
    try{
      const res=await fetch("spot-history.json",{cache:"no-cache"});const snapshot=await res.json();
      if(snapshot.source!=="https://data-api.binance.vision/api/v3/klines"||snapshot.end>Date.now()+5000)throw Error();
      archiveEnd=snapshot.end;
      for(const [s,r] of Object.entries(snapshot.rows))if(pairs.includes(s)&&Quant.valid(r,archiveEnd))archive[s]=r;
    }catch{}
    if(!version)choose(pair);
    if(!$("backtest").hidden)simulate();
  }
  bootstrap();
  setInterval(()=>{
    if(document.hidden)return;
    displayPrice();
    if(ws&&Date.now()-Math.max(started,liveAt)>50000)ws.close();
    if(Date.now()>pollAt&&version&&(Date.now()-liveAt>15000||q?.end!==Math.floor(Date.now()/step[frame])*step[frame]))readBars(version,false);
  },3000);
  setInterval(()=>{if(!document.hidden)health();},20000);
  setInterval(async()=>{
    if(document.hidden||account!=="btc"||!cloud?.state.quantity)return;
    try{const r=await SpotExchange.read("https://data-api.binance.vision/api/v3/ticker/bookTicker?symbol=BTCUSDT",{attempts:1,timeout:4000});
      if(r.symbol==="BTCUSDT"&&+r.bidPrice>0&&+r.bidPrice<=+r.askPrice)currentBook={at:Date.now(),bid:+r.bidPrice};
    }catch{}drawCurve();
  },5000);
  function resume(){if(document.hidden){disconnect();return;}health();pollAt=0;connect(version);}
  document.addEventListener("visibilitychange",resume);window.addEventListener("online",resume);
})();
