// One durable global interlock in the existing D1 binding. No account migration.
const controlId="terminal-policy-v1";
async function readControl(db) {
  const row=await db.prepare("SELECT revision, portfolio FROM white_paper WHERE workspace=?").bind(controlId).first();
  return row?{...JSON.parse(row.portfolio),revision:row.revision}:
    {revision:0,halted:false,settings:Quant.policy(),events:[],updated:0,epoch:0};
}
async function allowTrading(db,epoch){
  const c=await readControl(db);
  if(c.halted||epoch!=null&&c.epoch!==epoch){
    const e=new ApiError("Acil durdurma etkin veya kontrol değişti. Yeni işlem engellendi.",423);
    e.beforeDispatch=true;throw e;
  }
  return c;
}
async function setControl(request,env){
  requireTestnetUser(request,env);
  const db=database(env),body=await request.json();
  if(!["halt","resume","settings"].includes(body.action))throw new ApiError("Geçersiz komut.");
  for(let i=0;i<4;i++){
    const prev=await readControl(db),now=Date.now();
    if(body.action!=="halt"&&body.revision!==prev.revision)throw new ApiError("Ayarlar değişti. Güncel durumu kontrol et.",409);
    const halted=body.action==="settings"?prev.halted:body.action==="halt";
    if(body.action!=="settings"&&prev.halted===halted)return prev;
    let settings=prev.settings;
    if(body.action==="settings"){
      if(!body.settings||Object.keys(Quant.defaults).some(k=>!(k in body.settings)))throw new ApiError("Eksik ayar.");
      try{settings=Quant.policy(body.settings);}catch{throw new ApiError("Ayar sınırları aşıldı.",422);}
    }
    const state={halted,settings,updated:now,epoch:prev.epoch+1,
      events:[{action:body.action,time:now},...prev.events].slice(0,50)};
    const row=JSON.stringify(state);
    const q=prev.revision?db.prepare("UPDATE white_paper SET revision=revision+1, portfolio=?, updated_at=? WHERE workspace=? AND revision=?").bind(row,now,controlId,prev.revision):
      db.prepare("INSERT INTO white_paper(workspace,revision,portfolio,updated_at) VALUES (?,1,?,?) ON CONFLICT(workspace) DO NOTHING").bind(controlId,row,now);
    if((await q.run()).meta.changes)return {...state,revision:prev.revision+1};
  }
  throw new ApiError("Durdurma kaydı doğrulanamadı.",409);
}
async function terminalHealth(env){
  const db=database(env),[control,paper,cloud,demo]=await Promise.all([readControl(db),multiPaperLoad(db),loadCloud(db),autoLoad(db)]);
  const now=Date.now(),floor=Math.floor(now/autoHour)*autoHour;
  const status=(enabled,t,fail,checked)=>({enabled:!control.halted&&!!enabled,lastSuccess:t??null,
    lastCandle:checked==null?null:checked+autoHour,delayMs:t==null?null:Math.max(0,now-t),
    stale:!!enabled&&!control.halted&&(!t||now-t>4500000),failure:fail??null});
  const paperStatus=status(paper.enabled,paper.lastSuccess,paper.failure,paper.checked);
  const cloudStatus=status(true,cloud.state.processedAt??(cloud.state.last==null?null:cloud.state.last+autoHour),cloud.state.failure,cloud.state.last);
  const testnet=status(demo.enabled,demo.lastSuccess,demo.failure,demo.checked);
  return {version:"3.1",now,control,cloud:cloudStatus,paper:paperStatus,testnet,
    deviceSelected:!!demo.deviceId, pending:!!demo.pending,
    nextRun:control.halted?null:floor+420000+(now>=floor+420000?autoHour:0),
    degraded:[paperStatus,cloudStatus,testnet].some(s=>s.enabled&&(s.stale||s.failure))};
}
// Bounded read-only public data fallback. No arbitrary URLs, account data or credentials.
async function marketSeries(url){
  const pair=url.searchParams.get("symbol")||"",interval=url.searchParams.get("interval")||"";
  if(!pairCode.test(pair)||!["5m","15m","1h","4h","1d"].includes(interval))throw new ApiError("Parite veya zaman dilimi geçersiz.");
  const at=await SpotExchange.time(),rows=await SpotExchange.rows(pair,interval,480);
  return {at,rows};
}
function cloudDecision(current,raw,now,settings,book){
  const closed=WhiteAnalysis.closedRows(raw,now);
  const last=closed.at(-1),end=last[0]+autoHour,config=WhiteAnalysis.settings(current.config);
  if(current.state.last!=null&&current.state.last>=last[0])return current.state;
  const history=Quant.compact(closed.slice(-240)),score=Quant.analyze(history,end);
  if(!score)throw new ApiError("BTC için 200 ardışık kapanış gerekiyor.",422);
  const bid=Number(book?.bid),ask=Number(book?.ask);
  if(!Number.isSafeInteger(book?.at)||now-book.at>60000||book.at>now+5000||
     ![bid,ask].every(Number.isFinite)||bid<=0||ask<bid)throw new ApiError("BTC fiyatı güncel değil.",422);
  const state=structuredClone(current.state);
  state.history??=[];state.trades??=[];state.journal??=TradeJournal.seed(state.trades);
  const equity=()=>state.cash+state.quantity*bid*Quant.net;
  const closes=history.map(r=>r[4]);
  const signal=WhiteAnalysis.nextSignal(closes,closes.length-1,state.quantity,config.strategy);
  const day=PortfolioRisk.day(now);
  if(day!==state.sessionDay){
    state.sessionDay=day;state.dayOpening=state.history.at(-1)?.equity??equity();state.dailyLocked=false;
  }
  const dayCap=Math.min(config.dailyLoss||3,3)/100;
  const lock=()=>{state.dailyLocked=!!state.dailyLocked||equity()<=state.dayOpening*(1-dayCap);};
  lock();
  let exitPlan=null;
  const record=(side,price,size,fee,reason,realized=null)=>{
    state.count++;
    const order={id:"btc-"+last[0]+"-"+side,symbol:autoSymbol,side,status:"closed",price,size,filled:size,
      time:now,executedAt:now,candle:end,fee,reason,realized,partial:side==="SELL"&&state.quantity>0,cashAfter:state.cash};
    const snap=TradeJournal.snapshot(score,[config.strategy],reason,side==="SELL"?exitPlan:state.protect,now,{bid,ask});
    order.journalSnapshot=snap;TradeJournal.apply(state.journal,order,snap);
    if(side==="BUY")TradeJournal.observe(state.journal,autoSymbol,bid,now);
    state.trades.unshift(order);
    state.trades.length=Math.min(200,state.trades.length);
  };
  let outcome="Bekle";
  if(state.quantity>0){
    TradeJournal.observe(state.journal,autoSymbol,bid,now);
    const basis=state.entryCost/state.quantity;
    if(!Number.isFinite(basis)||basis<=0)throw new ApiError("BTC maliyeti doğrulanamadı.",409);
    state.atr??=score.atr;
    state.protect??=Quant.plan(basis,state.atr,settings);
    const position={basis,atr:state.atr,protect:state.protect};
    const action=Quant.manage(position,bid,
      signal==="SELL"||score.exit||state.dailyLocked||state.pending==="SELL");
    state.protect=position.protect;exitPlan=position.protect;
    if(action){
      const size=state.quantity*action.fraction,price=bid*(1-paperSlip),fee=size*price*paperFee;
      const realized=size*(price-basis)-fee;
      state.cash+=size*price-fee;state.quantity-=size;state.entryCost=state.quantity?basis*state.quantity:null;
      if(state.quantity)state.protect.partial=true;
      else {delete state.protect;delete state.atr;}
      outcome=state.dailyLocked?"Günlük zarar sınırı":action.reason;
      record("SELL",price,size,fee,outcome,realized);
    }else outcome="Pozisyon açık";
  }else if(state.dailyLocked)outcome="Günlük zarar sınırı";
  else if(score.score<settings.threshold)outcome="Skor yetersiz";
  else if(signal==="BUY"&&score.ready&&!score.exit&&ask/bid<=1.004&&Math.abs(ask/score.price-1)<=.025){
    const atr=config.stop?Math.min(score.atr,ask*config.stop/100/settings.atr):score.atr;
    const spend=Quant.size(equity(),state.cash,ask,atr,settings,0,config.budget);
    if(spend>=5){
      const price=ask*(1+paperSlip),fee=spend*paperFee;
      state.quantity=spend/price;state.entryCost=spend+fee;state.cash-=state.entryCost;
      state.atr=atr;state.protect=Quant.plan(state.entryCost/state.quantity,atr,settings);
      if(config.target){
        state.protect.target=Math.max(state.protect.target,price*(1+config.target/100));
        state.protect.final=Math.max(state.protect.final,state.protect.target+state.protect.unit/Quant.net);
      }
      outcome="Sanal alış";record("BUY",price,state.quantity,fee,WhiteAnalysis.strategies[config.strategy]+" · "+score.score+"/100");
    }else outcome="Risk bütçesi yetersiz";
  }
  lock();
  if(![state.cash,state.quantity,equity()].every(Number.isFinite)||state.cash<0||state.quantity<0)throw new ApiError("BTC bakiyesi doğrulanamadı.",409);
  delete state.failure;
  state.pending=null;state.pendingReason=null;state.last=last[0];state.processedAt=now;state.config=config;
  state.analysis={...score,outcome};
  state.history.push({time:end,equity:equity(),price:score.price,quotedAt:book.at});
  state.history=state.history.slice(-1000);
  return state;
}
