(()=>{
  const el=id=>document.getElementById(id);
  const num=(n,d=2)=>n==null||!Number.isFinite(n)?"—":n.toLocaleString("tr-TR",{maximumFractionDigits:d,minimumFractionDigits:d});
  const date=n=>n?new Date(n).toLocaleString("tr-TR",{timeZone:"Europe/Istanbul"}):"—";
  let state=null,busy=false;
  const names={classic:"Klasik",momentum:"Momentum",breakout:"Kırılım",pullback:"Geri çekilme",ensemble:"Çoklu motor"};
  const decisions = {
    cost:"Masraflar karşılanmıyor",bought:"Sanal alış",holding:"Pozisyon zaten açık",soldThisScan:"Bu taramada satıldı",
    marketRisk:"Piyasa risk filtresi",dailyLoss:"Günlük zarar sınırı",liquidity:"Hacim veya makas filtresi",
    priceMoved:"Fiyat sinyalden uzaklaştı",positionLimit:"5 pozisyon sınırı",cashLimit:"Yetersiz nakit",
    correlation:"Açık pozisyonla yüksek korelasyon",riskBudget:"Risk bütçesi yetersiz",
  };
  function row(values){const tr=document.createElement("tr");for(const value of values){const td=document.createElement("td");td.textContent=value;tr.append(td);}return tr;}
  function checklist(c){
    const r=c.review;
    if(!r)return "Kontroller yeni taramayla başlayacak";
    const info=[r.trend4h?"4 saat yükseliş":"4 saat teyidi yok","15 dk hacim "+num(r.volumeRatio)+"×",
      "Direnç "+num(r.level,8),r.failed?"Dirençten geri döndü":r.confirmed?"Kırılım teyitli":"Kırılım teyidi yok"];
    if(r.doubleTop)info.push("Çift tepe · destek kırıldı "+num(r.neck,8));
    if(c.breakEven)info.push("Başa baş "+num(c.breakEven,8),"3 ATR senaryosu %"+num(100*c.netMove));
    const cell=document.createElement("details"), title=document.createElement("summary");
    title.textContent=r.doubleTop||r.failed?"Formasyon uyarısı":"Kontrolleri gör";
    cell.append(title);
    for(const line of info){const div=document.createElement("div");div.textContent=line;cell.append(div);}
    return cell;
  }
  let candidateKey;
  function render(s){
    state=s;
    el("paper-toggle").textContent=s.enabled?"Durdur":"Başlat";
    el("paper-status").textContent=(s.enabled?"Aktif":"Kapalı")+" · Son başarılı tarama: "+date(s.lastSuccess)+(s.failure?" · "+s.failure.reason+" ("+date(s.failure.time)+")":"");
    el("paper-metrics").replaceChildren(...[["Nakit",s.cash],["Tahmini net portföy değeri",s.equity],["Gerçekleşen K/Z",s.realized],["Açık K/Z",s.unrealized],["Komisyon",s.fees],["Alış / satış",s.buys+" / "+s.sells]].map(([k,v])=>{
      const box=document.createElement("div");box.className="card";const label=document.createElement("div");label.textContent=k;const val=document.createElement("div");val.className="value";val.textContent=typeof v==="string"?v:num(v)+" USDT";box.append(label,val);return box;
    }));
    const plans=s.positions.filter(p=>p.plan);
    if(s.limits){
      const planned=plans.reduce((total,p)=>total+p.plan.loss,0);
      el("paper-risk").textContent="Stop seviyelerinde toplam kayıp "+num(planned)+" USDT · Yeni alışta işlem başına "+num(s.limits.trade)+
        " USDT · Toplam sınır "+num(s.limits.book)+" USDT · Günlük kayıp eşiği "+num(s.limits.day)+" USDT"+
        (s.session?.locked?" · Son taramada yeni alışlar durduruldu":"");
    }
    el("paper-plans").replaceChildren(...(plans.length?plans.map(({symbol,plan:p})=>row([symbol,num(p.stop,8),num(p.breakEven,8),
      num(p.target,8),num(p.loss,4),p.trailing?"İz süren stop":"Sabit stop"])):[row(["Açık plan yok","—","—","—","—","—"])]));
    const scan=s.scan;
    el("paper-scan").textContent=scan?"Piyasa: "+scan.universe+" · Uygun: "+scan.eligible+" · Analiz: "+scan.evaluated+" · Al sinyali: "+scan.signals+" · Ret: "+[...Object.entries(scan.excluded||{}),...Object.entries(scan.rejects||{})].map(([k,v])=>({volume:"hacim",spread:"makas",quality:"kalite",missing:"veri eksik",testnet:"Testnet",score:"skor veya teknik filtre",signal:"sinyal yok",cost:"masraf",fastMissing:"kısa mum eksik",riskOff:"piyasa/günlük risk",price:"fiyat sapması",risk:"portföy riski"}[k]||k)+": "+v).join(" · "):"Henüz doğrulanmış tarama yok.";
    const multi=scan?.mode==="multi";
    el("paper-strategies").textContent=multi?"5/15 dakika doğrulanan: "+scan.fastEvaluated+" · "+Object.entries(scan.strategies||{}).map(([k,v])=>(names[k]||k)+": "+v).join(" · "):"Henüz yeni çoklu strateji taraması tamamlanmadı.";
    const key=JSON.stringify(scan?.candidates??[]);
    if(key!==candidateKey){
      candidateKey=key;
      el("paper-candidates").replaceChildren(...(scan?.candidates?.length?scan.candidates.map(c=>{
        const tr=row([c.symbol,c.strategies.map(k=>names[k]||k).join(", "),String(c.score),decisions[c.outcome]??"—",""]);
        tr.children[4].append(checklist(c));
        return tr;
      }):[row(["Uygun sinyal kaydı yok","—","—","—","—"])]));
    }
    el("paper-positions").replaceChildren(...(s.positions.length?s.positions.map(p=>row([p.symbol,num(p.amount,8),num(p.basis,8),num(p.mark,8),num(p.value),num(p.unrealized),"—"])):[row(["Açık pozisyon yok","—","—","—","—","—","—"])]));
    el("paper-orders").replaceChildren(...(s.orders.length?s.orders.slice(0,40).map(o=>row([date(o.time),o.symbol,o.side==="BUY"?"Alış":"Satış",num(o.price,8),num(o.fee,4),num(o.realized),o.reason,num(o.cashAfter,4),o.id??"Önceki kayıt"])):[row(["Henüz işlem yok","—","—","—","—","—","—","—","—"])]));
  }
  // Market data is independent of account refreshes. Never write quotes to the ledger.
  const quotes=new Map(), ids=new Map();
  const clock=new Intl.DateTimeFormat("tr-TR",{timeZone:"Europe/Istanbul",timeStyle:"medium"});
  let socket=null, group="", retry=0, delay=1000, started=0, lastEvent=0;
  let pending=false, nextPoll=0, fullBook=false, dirty=true, lastPaint=0;
  function accept(symbol,price,at){
    if(!state?.positions.some(p=>p.symbol===symbol)||!Number.isFinite(price)||price<=0||
       (quotes.get(symbol)?.at??0)>at)return;
    quotes.set(symbol,{price,at});
    dirty=true;
  }
  function paint(){
    if(!state)return;
    const now=Date.now(), positions=state.positions;
    let total=state.cash, pnl=0, fresh=0, latest=0, complete=true;
    positions.forEach((p,i)=>{
      const q=quotes.get(p.symbol), mark=q?.price??p.mark;
      const at=q?.at??state.quotedAt, live=q && now-q.at<15000;
      if(live){fresh++;latest=Math.max(latest,at);}
      const value=mark>0?mark*p.amount*state.exitFactor:null;
      const profit=value==null?null:value-p.amount*p.basis;
      if(value==null)complete=false;
      else {total+=value;pnl+=profit;}
      const cells=el("paper-positions").children[i].children;
      cells[3].textContent=num(mark,8);
      cells[4].textContent=num(value,4);
      cells[5].textContent=num(profit,4);
      cells[5].style.color=profit<0?"#ff6578":profit>0?"#3eddb7":"";
      cells[6].textContent=(live?"":"Son kayıt · ")+(at?clock.format(at):"—");
    });
    const cards=el("paper-metrics").children;
    cards[1].children[1].textContent=num(complete?total:null,4)+" USDT";
    cards[3].children[1].textContent=num(complete?pnl:null,4)+" USDT";
    cards[3].children[1].style.color=complete&&pnl<0?"#ff6578":complete&&pnl>0?"#3eddb7":"";
    el("paper-live-status").textContent=!positions.length?"Açık pozisyon yok":
      "Canlı Spot "+fresh+"/"+positions.length+(latest?" · "+clock.format(latest)+" TSİ":"")+
      (fresh<positions.length?" · Eksik fiyatlar için son kayıt kullanılıyor. Bağlantı yeniden deneniyor.":" · Tahmini satış masrafları dahil");
    if(typeof window!=="undefined"&&window.dispatchEvent)window.dispatchEvent(new CustomEvent("wa-paper",{detail:{...state,equity:complete?total:null,unrealized:complete?pnl:null,fresh,latest}}));
    dirty=false;lastPaint=now;
  }
  function closeFeed(){
    const old=socket;socket=null;old?.close();
  }
  function connect(){
    if(socket||!group||Date.now()<retry||document.hidden)return;
    started=Date.now();lastEvent=0;
    try{
      const ws=new WebSocket("wss://data-stream.binance.vision/ws");
      socket=ws;
      ws.onopen=()=>{
        if(socket===ws)ws.send(JSON.stringify({method:"SUBSCRIBE",params:state.positions.map(p=>p.symbol.toLowerCase()+"@bookTicker"),id:1}));
      };
      ws.onmessage=event=>{
        if(socket!==ws||document.hidden)return;
        let m;try{m=JSON.parse(event.data);}catch{return;}
        if(!Number.isSafeInteger(m?.u)||m.u<=(ids.get(m.s)??0)||!(Number(m.b)>0)||!Number.isFinite(Number(m.b)))return;
        ids.set(m.s,m.u);lastEvent=Date.now();delay=1000;
        accept(m.s,Number(m.b),lastEvent);
      };
      ws.onerror=()=>ws.close();
      ws.onclose=()=>{
        if(socket!==ws)return;
        socket=null;retry=Date.now()+delay;delay=Math.min(30000,delay*2);nextPoll=0;
      };
    }catch{socket=null;retry=Date.now()+15000;}
  }
  async function poll(){
    const key=group, at=Date.now();
    if(!key||pending||at<nextPoll||document.hidden)return;
    if(state.positions.every(p=>at-(quotes.get(p.symbol)?.at??0)<5000))return;
    pending=true;nextPoll=at+3000;
    try{
      const url=new URL("https://data-api.binance.vision/api/v3/ticker/bookTicker");
      if(!fullBook)url.searchParams.set("symbols",JSON.stringify(state.positions.map(p=>p.symbol)));
      const list=await SpotExchange.read(url,{timeout:12000,attempts:1});
      if(key!==group||document.hidden)return;
      const bids=new Map(list.map(q=>[q.symbol,Number(q.bidPrice)]));
      for(const p of state.positions)accept(p.symbol,bids.get(p.symbol),at);
      fullBook=state.positions.some(p=>!bids.has(p.symbol));
    }catch(error){if(error.retryAt)nextPoll=error.retryAt;else fullBook=!fullBook;}
    finally{pending=false;}
  }
  let backupAt=0;
  async function backup(){
    if(!state?.positions.length||Date.now()<backupAt||state.positions.every(p=>Date.now()-(quotes.get(p.symbol)?.at||0)<15000))return;
    backupAt=Date.now()+10000;
    try{
      const r=await fetch("./api/paper/auto?live=1",{cache:"no-store",signal:AbortSignal.timeout(7500)});
      if(!r.ok)return;
      const s=await r.json();
      if(s.quoteMode==="live"&&Math.abs(Date.now()-s.quotedAt)<15000)
        for(const p of s.positions)accept(p.symbol,p.mark,s.quotedAt);
    }catch{}
  }
  function tick(){
    if(!state||document.hidden)return;
    const now=Date.now();
    if(socket&&now-(lastEvent||started)>30000){closeFeed();retry=now+2000;}
    connect();poll();backup();
    if(dirty||now-lastPaint>=1000)paint();
  }
  function sync(s){
    const key=s.positions.map(p=>p.symbol).sort().join(",");
    if(group!==key){
      closeFeed();group=key;retry=nextPoll=0;ids.clear();
      for(const sym of quotes.keys())if(!s.positions.some(p=>p.symbol===sym))quotes.delete(sym);
    }
    render(s);paint();tick();
  }
  async function load(change){
    if(busy)return;busy=true;el("paper-toggle").disabled=true;
    try {
      const response=await fetch(change===undefined?"/api/paper/auto?snapshot=1":"/api/paper/auto",change===undefined?{cache:"no-store",signal:AbortSignal.timeout(15000)}:{method:"POST",headers:{"Content-Type":"application/json","X-WA-Action":"1"},body:JSON.stringify({enabled:change})});
      const s=await response.json();if(!response.ok)throw Error(s.error||"Sanal portföy alınamadı");
      if(change===undefined)sync(s);
      else queueMicrotask(()=>load());
    }catch(e){
      el("paper-status").textContent="Bağlantı hatası: "+e.message;
      if(!state)el("paper-live-status").textContent="Portföy yeniden yükleniyor…";
    }
    finally{busy=false;el("paper-toggle").disabled=!state;}
  }
  fetch("exit-study.json",{cache:"no-store"}).then(r=>r.json()).then(({results,active})=>{
    const pct=n=>n==null?"—":"%"+num(n);
    const value=x=>pct(x.returnPct);
    el("exit-results").replaceChildren(...results.map(r=>{
      const selected=r[active];
      return row([r.month,value(r.before),value(r.fixed),value(r.after),value(r.wilder),pct(r.buyHold),
        pct(r.before.drawdownPct)+" / "+pct(selected.drawdownPct),String(selected.closed),pct(selected.winPct),num(selected.factor)]);
    }));
    el("exit-summary").textContent="Arşivdeki sabit stop "+results.filter(r=>r[active].returnPct>0).length+"/"+results.length+
      " ayda artıda kapandı. "+results.filter(r=>r[active].drawdownPct<r.before.drawdownPct).length+
      " ayda azami düşüş küçüldü. Bu karşılaştırma ileriye dönük kâr garantisi vermez.";
  }).catch(()=>{el("exit-summary").textContent="Karşılaştırma yüklenemedi.";});
  fetch("confirmation.json",{cache:"no-store"}).then(r=>r.json()).then(({results})=>{
    el("paper-evidence").replaceChildren(...results.map(({month,before,after})=>row([month,
      "%"+num(before.equity-100),"%"+num(after.equity-100),"%"+num(before.drawdown*100)+" / %"+num(after.drawdown*100)])));
  }).catch(()=>{el("paper-evidence").replaceChildren(row(["Sonuçlar alınamadı","—","—","—"]));});
  fetch("strategy-research.json",{cache:"no-store"}).then(r=>{if(!r.ok)throw Error();return r.json();}).then(r=>{
    el("paper-research-note").textContent=r.pairs.join(", ")+" · "+date(r.from)+" — "+date(r.to)+" · İki ayrı dönem. "+r.costs+". Sınırlı geçmiş test; gelecekte kâr garantisi değildir.";
    el("paper-research").replaceChildren(...Object.entries(r.strategies).map(([k,v])=>row([names[k]||k,num(v.train.equity-100)+"%",num(v.test.equity-100)+"%",String(v.test.sells),num(v.test.drawdown*100)+"%"])));
  }).catch(()=>{el("paper-research-note").textContent="Geçmiş test raporu alınamadı.";});
  el("paper-refresh").addEventListener("click",()=>load());
  el("paper-toggle").addEventListener("click",()=>load(!state.enabled));
  if(!location.hostname.endsWith(".github.io")){
    load();
    setInterval(tick,250);
    setInterval(()=>{if(!document.hidden)load();},12000);
    function resume(){retry=nextPoll=0;tick();load();}
    document.addEventListener("visibilitychange",()=>{if(document.hidden)closeFeed();else resume();});
    window.addEventListener("online",resume);
    window.addEventListener("pageshow",e=>{if(e.persisted)resume();});
  }
  else {
    for(const id of ["paper-toggle","paper-refresh","paper-risk"])el(id).hidden=true;
    const link=document.createElement("a");
    link.href=fallbackSite+"#paper-auto";link.textContent="Sanal hesabı özel panelde aç";
    el("paper-status").replaceChildren(link);
    el("paper-plans").replaceChildren(row(["Özel panelde","—","—","—","—","—"]));
  }
})();
