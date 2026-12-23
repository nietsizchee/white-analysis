"use strict";
// Public market data only. Raw Binance rows retain quote volume for strategy checks.
const SpotExchange = (() => {
  const spot="https://data-api.binance.vision", demo="https://testnet.binance.vision";
  const frames={"5m":300000,"15m":900000,"1h":3600000,"4h":14400000,"1d":86400000};
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  class ExchangeError extends Error {
    constructor(kind,message,status=0,retryAt=0){
      super(message); this.name=kind; this.httpStatus=status; this.retryAt=retryAt;
    }
  }
  function create({request=(...args)=>fetch(...args),now=()=>Date.now(),sleep=pause}={}){
    const pools=new Map();
    function pool(origin){
      if(origin!==spot&&origin!==demo)throw new ExchangeError("BadRequest","Piyasa adresi geçersiz.");
      if(!pools.has(origin))pools.set(origin,{next:0,block:null,clock:null});
      return pools.get(origin);
    }
    function check(origin){
      const p=pool(origin);
      if(p.block?.retryAt>now())throw p.block;
    }
    function status(origin,response){
      const code=response.status;
      if(code===418||code===429||code===451){
        const header=response.headers?.get("Retry-After")?.trim();
        const wait=header&&/^\d+$/.test(header)?Number(header)*1000:Date.parse(header)-now();
        const until=now()+Math.max(1000,Number.isFinite(wait)?wait:code===418?120000:60000);
        const err=new ExchangeError(code===451?"RestrictedLocation":"RateLimitExceeded",
          (origin===demo?"Testnet":"Spot")+" HTTP "+code+(code===451?" · Kaynak erişimi kısıtlı.":" · İstek sınırı. Bekleme süresi "+Math.ceil((until-now())/1000)+" sn."),code,until);
        const p=pool(origin);
        if(!p.block||p.block.retryAt<until)p.block=err;
        throw err;
      }
    }
    async function read(input,{timeout=8000,attempts=3,onSend}={}){
      const url=new URL(input), p=pool(url.origin);
      if(url.username||url.password||!/^\/api\/v3\/(time|klines|exchangeInfo|ticker\/(24hr|bookTicker))$/.test(url.pathname))
        throw new ExchangeError("BadRequest","Piyasa uç noktası geçersiz.");
      for(let i=0;i<attempts;i++){
        check(url.origin);
        const start=Math.max(now(),p.next);
        p.next=start+120;
        if(start>now())await sleep(start-now());
        check(url.origin);
        onSend?.(now());
        let res;
        try {
          res=await request(url,{redirect:"error",credentials:"omit",cache:"no-store",signal:AbortSignal.timeout(timeout)});
        } catch {
          if(i+1===attempts)throw new ExchangeError("NetworkError","Piyasa bağlantısı kurulamadı.");
        }
        if(res){
          status(url.origin,res);
          if(res.ok){
            try{return await res.json();}catch{throw new ExchangeError("BadResponse","Piyasa verisi çözülemedi.");}
          }
          if(![408,500,502,503,504].includes(res.status)||i+1===attempts)
            throw new ExchangeError("ExchangeNotAvailable","Piyasa verisi alınamadı (HTTP "+res.status+").",res.status);
        }
        await sleep(350*2**i);
      }
    }
    async function time(origin=spot,force=false){
      const p=pool(origin);
      check(origin);
      if(!force&&p.clock&&now()>=p.clock.at&&now()-p.clock.at<30000)return now()+p.clock.offset;
      let start;
      const {serverTime}=await read(origin+"/api/v3/time",{timeout:3500,attempts:2,onSend:t=>{start=t}});
      const end=now(),offset=serverTime-Math.round((start+end)/2);
      if(!Number.isSafeInteger(serverTime)||Math.abs(offset)>15000||end-start>4500||end<start)
        throw new ExchangeError("InvalidNonce","Binance saati veya ağ gecikmesi doğrulanamadı.");
      p.clock={offset,at:end};
      return end+offset;
    }
    async function rows(pair,interval="1h",limit=1000,endTime){
      const symbol=pair.replace("/","");
      if(!/^[\p{Lu}\p{Lo}0-9]{1,30}USDT$/u.test(symbol)||!Object.hasOwn(frames,interval)||
         !Number.isInteger(limit)||limit<1||limit>1000||(endTime!==undefined&&!Number.isSafeInteger(endTime)))
        throw new ExchangeError("BadRequest","Mum parametreleri geçersiz.");
      const url=new URL("/api/v3/klines",spot);
      url.search=new URLSearchParams({symbol,interval,limit:String(limit)});
      if(endTime!==undefined)url.searchParams.set("endTime",String(endTime));
      return read(url);
    }
    async function fetchOHLCV(pair,interval="1h",limit=100){
      const at=await time(), step=frames[interval];
      const raw=await rows(pair,interval,limit,Math.floor(at/step)*step-1);
      const engine=typeof module!=="undefined"?require("./engine.js"):WhiteAnalysis;
      return engine.closedRows(raw,at,step).map(r=>r.slice(0,6).map(Number));
    }
    return {read,time,rows,fetchOHLCV,check,status};
  }
  return {create,ExchangeError,...create()};
})();
if(typeof module!=="undefined")module.exports=SpotExchange;
