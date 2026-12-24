"use strict";
(()=>{
 const $=id=>document.getElementById(id);
 const fmt=(n,d=2)=>Number.isFinite(n)?n.toLocaleString("tr-TR",{maximumFractionDigits:d,minimumFractionDigits:d}):"—";
 const date=t=>Number.isFinite(t)?new Date(t).toLocaleString("tr-TR",{timeZone:"Europe/Istanbul"}):"—";
 const text=(tag,v)=>{const n=document.createElement(tag);n.textContent=v;return n;};
 function rows(id,values,cols){$(id).replaceChildren(...(values.length?values.map(v=>{const tr=document.createElement("tr");for(const x of v)tr.append(text("td",x));return tr;}):[(()=>{const tr=document.createElement("tr"),td=text("td","Henüz doğrulanmış kayıt yok");td.colSpan=cols;tr.append(td);return tr;})()]));}
 function notes(id,values){$(id).replaceChildren(...(values.length?values:["Henüz yeterli kayıt yok."]).map(v=>text("li",v)));}
 let report=null,current=null,busy=false;
 function render(){
  if(!report)return;
  const r=current=report[$("journal-account").value];
  $("journal-range").textContent=date(r.from)+" – "+date(r.to)+" TSİ · Son 7 gün";
  $("journal-summary").textContent=r.closed+" kapanış · "+r.valid+" net sonucu doğrulanmış · "+r.open.length+" izlenen açık pozisyon · "+r.legacy+" eski giriş · "+r.unmatched.length+" eşleşmeyen satış";
  $("journal-win").textContent=fmt(r.winRate)+"%";$("journal-pnl").textContent=fmt(r.net)+" USDT";
  rows("journal-scores",r.scorecard.map(s=>[s.name,s.n,fmt(s.winRate)+"%",fmt(s.avgReturn)+"%",fmt(s.net)]),5);
  notes("journal-errors",r.errors.map(x=>x.name+" · "+x.n+" işlem"));
  notes("journal-setups",r.setups.map(x=>x.name+" · "+fmt(x.net)+" USDT · n="+x.n+(x.n<10?" (küçük örneklem)":"")));
  const snapshot=e=>e?["Skor "+fmt(e.score,0)+"/100","RSI "+fmt(e.rsi),"MACD histogram "+fmt(e.macdHistogram,6),"ADX "+fmt(e.adx),"VWAP "+fmt(e.vwap,6),"ATR "+fmt(e.atr,6),"Trend "+(e.trend??"—"),"Stop "+fmt(e.stop,6),"Faktörler "+e.factors.join(", ")].join(" · "):"Kaydedilmemiş (eski işlem)";
  const trades=[...r.open,...r.trades].sort((a,b)=>(b.closedAt??b.time)-(a.closedAt??a.time));
  $("journal-trades").replaceChildren(...trades.map(t=>{
   const d=document.createElement("details");d.className="panel";
   d.append(text("summary",t.symbol+" · "+date(t.time)+" · "+(t.closedAt?fmt(t.realized)+" USDT / "+fmt(t.returnPct)+"%":"Açık")));
   d.append(text("p","Giriş: "+(t.entryReason??"—")+" · "+snapshot(t.entry)));
   d.append(text("p","Gözlenen MFE / MAE: "+fmt(t.mfe)+"% / "+fmt(t.mae)+"% · "+t.samples+" saatlik fiyat örneği · "+t.coverage));
   if(t.closedAt)d.append(text("p","Süre: "+fmt(t.durationMs/3600000)+" saat · "+t.diagnosis.labels.join("; ")));
   for(const x of t.exits)d.append(text("p","Satış "+date(x.time)+" · "+x.reason+" · "+fmt(x.realized)+" USDT · "+snapshot(x.exit)));
   return d;
  }));
  $("journal-unmatched").textContent=r.unmatched.length?r.unmatched.map(x=>x.symbol+" "+date(x.time)+" "+fmt(x.realized)+" USDT (giriş eşleşmedi)").join(" · "):"";
  $("journal-copy").disabled=false;
 }
 async function refresh(){
  if(busy)return;busy=true;
  try{const res=await fetch("/api/journal",{cache:"no-store"});if(!res.ok)throw Error();report=await res.json();render();$("journal-status").textContent="Son okuma: "+date(Date.now())+" TSİ";}
  catch{$("journal-status").textContent="Özel sunucu günlüğü okunamadı. GitHub Pages yalnızca statik önizlemedir."; }
  finally{busy=false;}
 }
 $("journal-refresh").onclick=refresh;$("journal-account").onchange=render;
 $("journal-copy").onclick=async()=>{
  if(!report)return;
  const body="WHITE ANALYSIS 3.1 — Son 7 gün (sanal BTC ve çoklu Spot)\nKural tabanlı teşhisler ilişki gösterir, nedensellik veya başarı garantisi değildir. MFE/MAE saatlik gözlenen fiyatlardan; eksik geçmiş doldurulmaz.\n"+JSON.stringify(report,null,2);
  try{await navigator.clipboard.writeText(body);$("journal-status").textContent="Rapor kopyalandı.";}
  catch{$("journal-export").hidden=false;$("journal-export").value=body;$("journal-export").select();$("journal-status").textContent="Raporu seçip kopyalayın.";}
 };
 window.addEventListener("hashchange",()=>{if(location.hash==="#journal")refresh();});
 if(location.hash==="#journal")refresh();
 setInterval(()=>{if(!document.hidden&&location.hash==="#journal")refresh();},60000);
})();
