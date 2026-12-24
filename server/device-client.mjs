// Private panel only. This independent client signs on the user's device.
// The server never supplies a key, signature, trading instruction or proxy.
const testnetOrigin = "https://testnet.binance.vision";
const wsOrigin = "wss://ws-api.testnet.binance.vision/ws-api/v3";
const spot = "https://data-api.binance.vision/api/v3/";
class ApiError extends Error {}
const upstream = error => error;
const encoder = new TextEncoder();
const hex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, "0")).join("");
const hmac = secret => crypto.subtle.importKey("raw",encoder.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);

// A verified REST clock is required on the same device before opening a signed
// WebSocket session. A restriction never triggers a host or location change.
async function openDemo() {
  await SpotExchange.time(testnetOrigin,true);
  const socket = new WebSocket(wsOrigin);
  const pending = new Map();
  const disconnected = () => new ApiError("Cihazın Testnet bağlantısı kesildi. Bekleyen emir yeniden gönderilmez.");
  function close(){
    for(const item of pending.values())item.reject(disconnected());
    pending.clear();
    socket.close();
  }
  socket.onclose = close;
  socket.onmessage = event => {
    let data;
    try { data=JSON.parse(event.data); } catch { close(); return; }
    const item=pending.get(data.id);
    if(!item)return;
    if(data.status===200 && data.result!=null) return item.resolve(data.result);
    const code=Number(data.error?.code);
    const error=new ApiError(data.status===451?"Binance bu cihazın Testnet erişimini kısıtladı (HTTP 451).":
      code===-2015?"Testnet anahtarı, IP veya hesap yetkisi reddedildi (-2015).":
      code===-1022?"Testnet HMAC imzası doğrulanmadı (-1022).":
      "Testnet isteği reddedildi ("+(Number.isInteger(code)?code:Number(data.status))+").");
    error.binanceCode=code;
    error.httpStatus=data.status;
    if([418,429].includes(data.status)) error.retryAt=Math.max(Date.now()+60000,Number(data.error?.data?.retryAfter)||0);
    item.reject(error);
  };
  function ask(method,params={}){
    return new Promise((resolve,reject)=>{
      if(socket.readyState!==1)return reject(disconnected());
      const id=crypto.randomUUID();
      const finish=fn=>value=>{clearTimeout(timer);pending.delete(id);fn(value);};
      const timer=setTimeout(()=>finish(reject)(disconnected()),10000);
      pending.set(id,{resolve:finish(resolve),reject:finish(reject)});
      try {socket.send(JSON.stringify({id,method,params}));}catch{finish(reject)(disconnected());}
    });
  }
  try {
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(disconnected()),9000);
      socket.onerror=()=>{clearTimeout(timer);reject(disconnected());};
      socket.onopen=()=>{clearTimeout(timer);resolve();};
    });
    const start=Date.now(), {serverTime}=await ask("time"), end=Date.now();
    const delta=serverTime-Math.round((start+end)/2);
    if(!Number.isSafeInteger(serverTime)||Math.abs(delta)>15000||end-start>4500||end<start)
      throw new ApiError("Testnet saati cihazda doğrulanamadı.");
    return {close,async signed(access,method,params){
      if(!["account.status","myTrades","order.status","order.place"].includes(method))throw new ApiError("Yöntem geçersiz.");
      const args={...params,apiKey:access.key,timestamp:Date.now()+delta,recvWindow:5000};
      const payload=Object.keys(args).sort().map(k=>k+"="+args[k]).join("&");
      args.signature=hex(await crypto.subtle.sign("HMAC",access.signer,encoder.encode(payload)));
      if(method==="order.place"&&!access.active()){
        const err=new ApiError("Cihaz işlemleri durduruldu.");err.beforeDispatch=true;throw err;
      }
      return ask(method,args);
    }};
  }catch(error){close();throw error;}
}

async function checkAccount(session,access) {
  const a=await session.signed(access,"account.status",{omitZeroBalances:true});
  if(a?.canTrade!==true || a.accountType!=="SPOT" || !Array.isArray(a.balances) || !/^\d+$/.test(String(a.uid)))
    throw new ApiError("Spot Testnet hesabı ve işlem izni doğrulanamadı.");
  if(access.uid && access.uid!==String(a.uid))throw new ApiError("Testnet hesabı değişti. Cihaz işlemleri durdu.");
  return a;
}

async function testnetPublic(path,query){
  const url=new URL(path,testnetOrigin);
  url.search=new URLSearchParams(query);
  return SpotExchange.read(url,{attempts:2,timeout:8500});
}
async function testnetCall(access,method,path,params){
  const {socket,authorize}=access;
  if(method==="GET"&&path==="/api/v3/account")return checkAccount(socket,access);
  if(method==="GET"&&path==="/api/v3/myTrades"){
    const orderId=Number(params.orderId);
    if(!Number.isSafeInteger(orderId))throw new ApiError("Emir numarası doğrulanamadı.");
    return socket.signed(access,"myTrades",{...params,orderId});
  }
  if(path!=="/api/v3/order"||!pairCode.test(params.symbol))throw new ApiError("Geçersiz Testnet isteği.");
  if(method==="GET")return socket.signed(access,"order.status",params);
  if(method!=="POST"||params.type!=="MARKET"||!/^wa-auto-[a-f0-9]{28}$/.test(params.newClientOrderId)||
    !(params.side==="BUY"?Number(params.quoteOrderQty)>0&&Number(params.quoteOrderQty)<=20&&params.quantity===undefined:
      params.side==="SELL"&&Number(params.quantity)>0&&params.quoteOrderQty===undefined))
    throw new ApiError("Demo emri risk sınırlarını karşılamıyor.");
  try { await authorize(params.newClientOrderId); }
  catch (error) { error.beforeDispatch=true; throw error; }
  return socket.signed(access,"order.place",params);
}

async function collectLocal(positions,active,progress){
  const [catalog,tickers]=await Promise.all([SpotExchange.read(spot+"exchangeInfo?permissions=SPOT&symbolStatus=TRADING"),
    SpotExchange.read(spot+"ticker/24hr?symbolStatus=TRADING")]);
  const capturedAt=await SpotExchange.time(undefined,true), end=Math.floor(capturedAt/autoHour)*autoHour-1;
  const pairs=catalog.symbols.filter(x=>x.status==="TRADING"&&x.isSpotTradingAllowed&&x.quoteAsset==="USDT");
  const lookup=new Map(tickers.map(t=>[t.symbol,t]));
  const excluded={testnet:0,missing:0,volume:0,quality:0,spread:0};
  const selected=new Map();
  let eligible=0, higher=0;
  for (const {symbol} of pairs){
    const q=lookup.get(symbol);
    const required=symbol===autoSymbol||Object.hasOwn(positions,symbol);
    if(Number(q?.priceChangePercent)>0)higher++;
    const bid=Number(q?.bidPrice),ask=Number(q?.askPrice),volume=Number(q?.quoteVolume);
    const age=capturedAt-Number(q?.closeTime);
    let why=!q?"missing":![bid,ask,volume,age].every(Number.isFinite)||bid<=0||ask<bid||age>120000||age< -5000?"quality":
      volume<1e6?"volume":ask/bid>1.004?"spread":null;
    if(why)excluded[why]++;else eligible++;
    if(!why||(required&&["volume","spread"].includes(why)))selected.set(symbol,{symbol,bid,ask,volume});
  }
  const markets=[...selected.values()];
  for(let i=0;i<markets.length;i+=5){
    if(!active())throw new ApiError("Cihaz taraması durdu.");
    await Promise.all(markets.slice(i,i+5).map(async m=>{
      const raw=await SpotExchange.rows(m.symbol,"1h",240,end);
      m.rows=Quant.compact(WhiteAnalysis.closedRows(raw,capturedAt));
      if(m.rows.length!==240){
        if(m.symbol===autoSymbol||Object.hasOwn(positions,m.symbol))throw new ApiError("Kapanmış mumlar eksik.");
        m.skip=true;eligible--;excluded.quality++;
      }
    }));
    progress(Math.min(i+5,markets.length),markets.length);
  }
  for(let j=markets.length-1;j>=0;j--)if(markets[j].skip)markets.splice(j,1);
  const quotes=new Map((await SpotExchange.read(spot+"ticker/bookTicker")).map(q=>[q.symbol,q]));
  for(const item of markets){
    item.bid=Number(quotes.get(item.symbol)?.bidPrice);
    item.ask=Number(quotes.get(item.symbol)?.askPrice);
  }
  const quotedAt=await SpotExchange.time(undefined,true);
  return {quotedAt,markets,universe:pairs.length,eligible,excluded,breadth:higher/pairs.length,capturedAt,complete:true};
}

// Shared core has the same position caps, filters, fees and pending-order checks.
const database=env=>env;
const autoLoad=db=>db.load();
const autoSave=(db,state,changes)=>db.save(state,changes);
const autoUnseal=async env=>env.access;
const loadCloud=db=>db.cloud();
/* shared engine */

function openStore(){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open("white-analysis-spot-testnet",1);
    req.onupgradeneeded=()=>req.result.createObjectStore("device");
    req.onerror=()=>reject(new ApiError("Tarayıcı depolaması kapalı."));
    req.onsuccess=()=>{
      const db=req.result;
      function transaction(name,change){
        return new Promise((done,fail)=>{
          const tx=db.transaction("device",change?"readwrite":"readonly");
          const store=tx.objectStore("device");
          const read=store.get(name);
          let value,problem;
          read.onsuccess=()=>{
            try{
              value=change?change(read.result):read.result;
              if(change) value==null?store.delete(name):store.put(value,name);
            } catch(error){problem=error;tx.abort();}
          };
          tx.oncomplete=()=>done(value);
          tx.onabort=()=>fail(problem||new ApiError("Cihaz kaydı doğrulanamadı."));
        });
      }
      resolve(transaction);
    };
  });
}
async function remember(access) {
  const wrap=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv},wrap,encoder.encode(access.key));
  return {encrypted,iv,wrap,signer:access.signer,uid:access.uid};
}
async function restore({encrypted,iv,wrap,signer,uid}){
  const bytes=await crypto.subtle.decrypt({name:"AES-GCM",iv},wrap,encrypted);
  return {signer,uid,key:new TextDecoder().decode(bytes)};
}
function initial(uid) {
  return {uid,revision:0,checked:null,positions:{},dust:{},recentOrders:[],pending:null,enabled:true,
    ledger:{since:null,buys:0,sells:0,realized:0,knownSells:0,unpricedSells:0,fees:{}}};
}
function canSwitch(state){
  return !state?.pending && !Object.keys(state?.positions??{}).length;
}
function localLedger(store,uid){
  const name="ledger-"+uid;
  return {
    load:async()=>await store(name)??initial(uid),
    save:(old,patch)=>store(name,stored=>{
      if((stored?.revision??0)!==old.revision||old.uid!==uid)throw new ApiError("Cihaz kaydı başka sekmede değişti.");
      return {...old,...patch,revision:old.revision+1};
    })
  };
}

export async function mountDevice({api,refresh}) {
  const el=id=>document.getElementById("device-"+id);
  const form=el("form"), run=el("start"), halt=el("stop"), release=el("release");
  const say=(s,bad=false)=>{el("status").textContent=s;el("status").classList.toggle("error",bad);};
  const at=t=>new Date(t).toLocaleString("tr-TR",{timeZone:"Europe/Istanbul"})+" TSİ";
  const money=x=>Number.isFinite(x)?x.toLocaleString("tr-TR",{minimumFractionDigits:2,maximumFractionDigits:4}):"—";
  let access,deviceId,store,remembered=false,running=false,busy=false,next=0,claimed=false,reachable=false,other=false;
  const control=async action=>{
    try {return await api("testnet/device",{action,deviceId});}
    catch(error){throw new ApiError(error.message||"Cihaz yetkisi doğrulanamadı.");}
  };
  const active=()=>!window.waBlocked&&running&&!document.hidden&&navigator.onLine;
  const render=state=>{
    const data=autoStatus(state);
    const rows=data.positions.map(p=>p.symbol+" × "+p.quantity.toLocaleString("tr-TR",{maximumFractionDigits:8})).join(" · ");
    const text=[data.lastSuccess?"Son cihaz taraması "+at(data.lastSuccess):"Cihazda henüz tarama yok",
      "Son değerleme "+money(data.equity)+" USDT","Açık K/Z "+money(data.unrealized)+" USDT",
      "Alış / satış "+data.ledger.buys+" / "+data.ledger.sells,"Gerçekleşen K/Z "+money(data.ledger.realized)+" USDT",
      rows||"Açık pozisyon yok",data.pending?"Sonucu beklenen emir "+data.pendingSymbol:""];
    if(data.lastOrder)text.push("Son emir "+data.lastOrder.symbol+" · "+data.lastOrder.status);
    el("ledger").textContent=text.filter(Boolean).join(" · ");
  };
  function buttons(){
    el("approval").hidden=run.hidden=running||!access; halt.hidden=!running;
    release.hidden=!claimed||running;
    form.hidden=!reachable||!!access||other;
    el("reset").hidden=!other;
    el("forget").hidden=(!access&&!remembered)||running;
    for(const b of [run,release,el("forget"),el("test"),el("connect"),el("reset")])b.disabled=busy;
  }
  function demoError(error){
    if(error?.httpStatus===451)return "Binance bu bağlantıya izin vermiyor (HTTP 451). Cihazda emir gönderimi durdu.";
    if(error instanceof ApiError || error instanceof SpotExchange.ExchangeError)return error.message;
    return "Cihaz bağlantısı doğrulanamadı. Tarayıcı ve ağ izinlerini kontrol et.";
  }
  async function action(fn){
    if(busy)return;
    busy=true; buttons();
    try{await fn();}catch(error){
      if(error.httpStatus===451||[-2015,-1022].includes(error.binanceCode)){running=false;reachable=false;}
      say(demoError(error),true);
    }
    finally{busy=false; buttons();}
  }
  async function verify(input,save){
    if(!store)throw new ApiError("Cihaz depolaması hazır değil.");
    say("Testnet hesabı bu cihazdan kontrol ediliyor…");
    const session=await openDemo();
    try{
      const account=await checkAccount(session,input);
      const uid=String(account.uid), previous=await store("lastAccount");
      if(previous && previous!==uid && !canSwitch(await store("ledger-"+previous)))
        throw new ApiError("Önceki cihaz hesabında pozisyon veya bekleyen emir var.");
      input.uid=uid;
      const state=await localLedger(store,uid).load();
      if(save!==undefined){
        const saved=save?await remember(input):null;
        await store("access",()=>saved);remembered=!!saved;
      }
      await store("lastAccount",()=>uid);
      access=input; render(state);
      say("Cihaz hesabı doğrulandı. Otomatik demo işlemleri başlatılmadı.");
    }finally{session.close();}
  }
  async function step(){
    if(!active()||busy||Date.now()<next)return;
    await action(async()=>{
      next=Date.now()+60000;
      await navigator.locks.request("wa-device-testnet",{ifAvailable:true},async lock=>{
        if(!lock){say("Tarama diğer sekmede çalışıyor.");return;}
        const ledger=localLedger(store,access.uid);
        const state=await ledger.load();
        const check=async()=>{
          if(!active()||!(await control("check")).active||!active()||await store("lastAccount")!==access.uid)
            throw new ApiError("Bu sekmede cihaz modu etkin değil.");
        };
        try {await check();}catch(error){running=false;throw error;}
        const hour=Math.floor(Date.now()/autoHour)*autoHour-autoHour;
        if(!state.enabled){running=false;say("Bu hesapta cihaz işlemleri durduruldu.");return;}
        if(!state.pending && state.checked>=hour){
          render(state);say("Cihaz modu açık. Bu saatin kapanışı işlendi.");return;
        }
        const cloud=()=>api("cloud");
        if(!state.pending && (await cloud()).state.last!==hour){
          say("Cihaz modu açık. BTC bulut kapanışı bekleniyor.");return;
        }
        let session;
        try {
          await SpotExchange.time(testnetOrigin,true);
          const scan=state.pending?undefined:await collectLocal(state.positions,active,
            (n,total)=>say("Cihaz taraması · "+n+" / "+total+" çift"));
          await check();
          session=await openDemo();
          const policy=(await api("health")).control;
          if(policy.halted)throw new ApiError("Acil durdurma etkin.");
          const authorize=async id=>{
            const latest=(await api("health")).control;
            if(latest.halted||latest.epoch!==policy.epoch)throw new ApiError("Güncel risk izni yok.");
            await check();
            const stored=await ledger.load();
            if(!active()||stored.pending?.id!==id||Date.now()-stored.pending.started>15000||
              Math.floor(Date.now()/autoHour)*autoHour-autoHour!==hour)
              throw new ApiError("Emir için güncel cihaz onayı doğrulanamadı.");
          };
          const result=await runScan({...ledger,cloud,policy:policy.settings,access:{...access,socket:session,authorize,active}},scan);
          render(result);
          if(!result.enabled)running=false;
          say(result.pending?"Emir yanıtı bekleniyor. Yalnız durum sorgulanacak.":result.note||
            (result.enabled?"Cihaz taraması tamamlandı.":"Cihaz modu durdu."),!!result.pending);
        }catch(error){
          if(error.httpStatus===451||[-2015,-1022].includes(error.binanceCode))running=false;
          next=Math.max(next,error.retryAt||0);
          render(await ledger.load());throw error;
        }finally{session?.close();}
      });
    });
  }
  window.addEventListener("wa-stop",()=>{if(!running)return;running=false;buttons();say("Acil durdurma etkin. Yeni cihaz emri gönderilmez.");});
  el("test").onclick=()=>action(async()=>{
    say("Bu cihazdan Testnet saati ve WebSocket bağlantısı kontrol ediliyor…");
    const session=await openDemo();
    try{
      reachable=true;
      if(access)await checkAccount(session,access);
      say(access?"Cihaz ve hesap doğrulandı.":"Cihaz Testnet’e erişiyor. Hesap doğrulaması için Testnet anahtarını gir.");
    }finally{session.close();}
  });
  form.onsubmit=event=>{
    event.preventDefault();
    if(busy)return;
    const key=el("key").value.trim(),secret=el("secret").value.trim(),save=el("remember").checked;
    form.reset();
    action(async()=>{
      if(![key,secret].every(s=>/^[a-zA-Z0-9]{16,160}$/.test(s)))throw new ApiError("HMAC Testnet anahtarlarını kontrol et.");
      await verify({key,signer:await hmac(secret)},save);
    });
  };
  run.onclick=async()=>{
    await action(async()=>{
      if(!navigator.locks||!access)throw new ApiError("Cihaz hesabı veya tarayıcı kilidi kullanılamıyor.");
      if(!el("consent").checked)throw new ApiError("Cihazda otomatik demo işlemlerini onayla.");
      el("consent").checked=false;
      const session=await openDemo();
      try{await checkAccount(session,access);}finally{session.close();}
      if(!(await control("claim")).active)throw new ApiError("Cihaz modu etkinleştirilemedi.");
      claimed=true; next=0;
      const ledger=localLedger(store,access.uid),state=await ledger.load();
      if(!state.enabled)await ledger.save(state,{enabled:true});
      await refresh();
      running=true;
      say("Cihaz modu açık. Sayfayı ön planda tut.");
    });
    await step();
  };
  halt.onclick=async()=>{
    running=false;buttons();
    if(access)await store("ledger-"+access.uid,state=>state && !state.pending?{...state,enabled:false,revision:state.revision+1}:state).catch(()=>{});
    say("Cihazda yeni emirler durdu. Sunucu kapalı kalır. Açık pozisyonlar korunur.");
  };
  release.onclick=()=>action(async()=>{
    const uid=await store("lastAccount");
    if(uid&&!canSwitch(await store("ledger-"+uid)))throw new ApiError("Bekleyen emir veya açık pozisyon varken mod değiştirilemez.");
    await control("release");claimed=false;
    say("Cihaz modu kapandı. Sunucu otomatik işlemleri kapalı.");await refresh();
  });
  el("reset").onclick=()=>action(async()=>{
    if(!other || !window.confirm("Önceki cihaz erişimini durdurmak istiyor musun? Önce Binance Testnet’te bekleyen emir ve açık pozisyon olmadığını kontrol et. Sunucu otomatik işlemleri kapalı kalacak."))return;
    await control("reset");other=false;
    say("Önceki cihaz durduruldu. Testnet erişimini yeniden kontrol et.");await refresh();
  });
  el("forget").onclick=()=>action(async()=>{
    await store("access",()=>null);
    remembered=false;access=null;form.reset();say("Cihaz anahtarı kaldırıldı. İşlem geçmişi korundu.");
  });
  window.addEventListener("pagehide",()=>{running=false;form.reset();access=null;buttons();});
  window.addEventListener("pageshow",event=>{if(event.persisted)location.reload();});
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)step();});
  setInterval(step,30000);
  el("panel").hidden=false;
  buttons();
  await action(async()=>{
    store=await openStore();
    deviceId=await store("id",id=>id??crypto.randomUUID());
    const info=await control("check");
    claimed=info.active;
    if(info.occupied&&!claimed){other=true;say("Testnet başka bir cihazda etkin.");return;}
    const saved=await store("access");
    if(saved){
      remembered=true;
      await verify(await restore(saved));
    }
    else if(claimed)say("Bu cihaz seçili. Devam etmek için Testnet hesabını doğrula.");
  });
}
