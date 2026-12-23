const test=require('node:test'), assert=require('node:assert/strict'), vm=require('node:vm'), fs=require('node:fs');
test("wallet streams independently, handles partial fallback, stale quotes and reconnect",async()=>{
 const elements={}, timers={}, sockets=[];
 const element=()=>({children:[],style:{},append(...nodes){this.children.push(...nodes)},replaceChildren(...nodes){this.children=nodes},addEventListener(){}});
 const get=id=>elements[id]??=element();
 const pairs=['JSTUSDT','BARDUSDT','MONUSDT','币安人生USDT','ALLOUSDT'];
 const positions=pairs.map(symbol=>({symbol,amount:1,basis:1,mark:1}));
 let now=Date.now(),offline=false;
 class WS{constructor(){sockets.push(this)} send(s){this.params=JSON.parse(s).params} close(){this.onclose()}}
 const context={document:{getElementById:get,createElement:element,addEventListener(){}},window:{addEventListener(){}},location:{hostname:"test.chatgpt.site"},URL,AbortSignal,WebSocket:WS,
 Date:class extends Date{static now(){return now}},setInterval(fn,n){timers[n]=fn},
 fetch:async(url,opts)=>{
   assert.ok(!opts.method);
   if(offline||String(url).includes('research'))throw Error('offline');
   return {ok:true,json:async()=>String(url).includes('bookTicker')?[{symbol:pairs[0],bidPrice:'2'}]:{cash:10,positions,orders:[],exitFactor:.99}};
 }};
 vm.runInNewContext(fs.readFileSync("web/exchange.js","utf8")+"\n"+fs.readFileSync("web/paper-auto.js","utf8"),context);
 await new Promise(setImmediate);
 const ws=sockets[0], tick=timers[250], status=()=>get('paper-live-status').textContent;
 ws.onopen();assert.equal(ws.params.length,5);
 tick();assert.match(status(),/1\/5/);
 const update=(s,u,b)=>ws.onmessage({data:JSON.stringify({s,u,b})});
 pairs.forEach(s=>update(s,4,3));update(pairs[0],3,7);tick();
 assert.match(status(),/5\/5/);
 const metric=i=>get('paper-metrics').children[i].children[1].textContent;
 assert.equal(metric(1),'24,8500 USDT');assert.equal(metric(3),'9,8500 USDT');
 offline=true;await timers[12000]();update(pairs[0],5,4);tick();
 assert.equal(metric(3),'10,8400 USDT');
 ws.close();now+=16000;tick();assert.match(status(),/0\/5/);assert.equal(sockets.length,2);
 sockets[1].onmessage({data:JSON.stringify({s:pairs[1],u:8,b:2})});tick();assert.match(status(),/1\/5/);
});
