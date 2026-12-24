"use strict";
// Exchange increments need not be powers of ten. Use fixed-point arithmetic.
const SpotRules=(()=>{
  const scale=10n**16n;
  function units(x){
    const s=typeof x==="number"&&Number.isFinite(x)&&x>=0?x.toString():String(x);
    if(!/^\d{1,24}(?:\.\d{1,24})?(?:e-?\d{1,2})?$/i.test(s))throw Error("Geçersiz ondalık değer");
    const [d,e="0"]=s.split(/e/i),[a,b=""]=d.split(".");
    const n=16+Number(e)-b.length,raw=BigInt(a+b);
    return n<0?raw/10n**BigInt(-n):raw*10n**BigInt(n);
  }
  const format=x=>(x/scale)+"."+(x%scale).toString().padStart(16,"0").replace(/0+$/,"").padEnd(1,"0");
  const gcd=(x,y)=>y===0n?x:gcd(y,x%y);
  const grid=(a,b)=>b>0n?a/gcd(a,b)*b:a;
  const min=(a,b)=>a<b?a:b;
  function precision(n){
    if(!Number.isInteger(n)||n<0||n>16)throw Error("Hassasiyet doğrulanamadı");
    return 10n**BigInt(16-n);
  }
  function floor(value,step){
    const s=units(step);
    if(s<=0n)throw Error("Geçersiz adım");
    return format(units(value)/s*s);
  }
  function prepare(info,side,reference,budget,held){
    if(!["BUY","SELL"].includes(side)||!info||info.status!=="TRADING"||!info.isSpotTradingAllowed||
      info.quoteAsset!=="USDT"||!info.orderTypes?.includes("MARKET")||!Array.isArray(info.filters))
      throw Error("Spot MARKET kuralı eksik");
    const buy=side==="BUY",all=info.filters,priceFilter=all.find(f=>f.filterType==="PRICE_FILTER");
    const lots=all.filter(f=>["LOT_SIZE","MARKET_LOT_SIZE"].includes(f.filterType));
    if(!priceFilter||!lots.some(f=>f.filterType==="LOT_SIZE")||!all.some(f=>["NOTIONAL","MIN_NOTIONAL"].includes(f.filterType)))
      throw Error("Parite filtreleri eksik");
    if(!units(priceFilter.tickSize)||!units(lots.find(f=>f.filterType==="LOT_SIZE").stepSize))throw Error("Parite adımı eksik");
    const tick=units(priceFilter.tickSize)||precision(info.quotePrecision??8),ref=units(reference);
    const price=((ref+(buy?tick-1n:0n))/tick)*tick;
    if(!price||price<units(priceFilter.minPrice)||units(priceFilter.maxPrice)&&price>units(priceFilter.maxPrice))
      throw Error("Fiyat izin verilen aralıkta değil");
    const increment=lots.reduce((g,f)=>grid(g,units(f.stepSize)),precision(info.baseAssetPrecision));
    const useQuote=buy||held==null;
    const cap=useQuote?units(budget):0n;
    if(useQuote&&(!cap||cap>20n*scale))throw Error("İşlem sınırı 20 USDT");
    let qty=useQuote?cap*scale/price:units(held);
    for(const f of lots)if(units(f.maxQty))qty=min(qty,units(f.maxQty));
    qty=qty/increment*increment;
    const quoteStep=precision(info.quoteAssetPrecision??info.quotePrecision??8);
    const amount=qty*price/scale/quoteStep*quoteStep;
    if(!qty||!amount||lots.some(f=>qty<units(f.minQty)))throw Error("Miktar alt sınırın altında");
    for(const f of all){
      if(!["MIN_NOTIONAL","NOTIONAL"].includes(f.filterType))continue;
      if((f.filterType==="MIN_NOTIONAL"?f.applyToMarket:f.applyMinToMarket)!==false&&amount<units(f.minNotional))
        throw Error("Minimum emir tutarı sağlanmadı");
      if(f.applyMaxToMarket&&units(f.maxNotional)&&amount>units(f.maxNotional))throw Error("Azami tutar aşıldı");
    }
    if(buy&&!info.quoteOrderQtyMarketAllowed)throw Error("USDT ile piyasa alımı kapalı");
    // MARKET has no price parameter. Never send a price or both quantity fields.
    return {price:format(price),quantity:format(qty),quote:format(amount),
      params:buy?{quoteOrderQty:format(amount)}:{quantity:format(qty)}};
  }
  return {floor,prepare};
})();
if(typeof module!=="undefined")module.exports=SpotRules;
