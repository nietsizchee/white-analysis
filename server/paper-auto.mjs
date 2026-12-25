// Independent, server-side simulation. No Binance signed or order API is called.
const multiPaperId = "multi-spot-paper";
const paperFee = .001, paperSlip = .0005;
const paperNet = (1-paperFee)*(1-paperSlip);
const paperProfitTarget = 1;
const limits = {trade:.4,book:1.5,day:1.5};
function protection(p,trail=false){
  if(p.protect){
    const a=p.protect;
    return {...a,target:a.partial?a.final:a.target,loss:Math.max(0,p.basis-a.stop*paperNet)*p.amount};
  }
  const base=p.basis-2*p.atr, target=p.basis+3*p.atr, breakEven=p.basis/paperNet;
  const trailing=trail&&p.peakBid>=p.basis+2*p.atr;
  const stop=trailing?Math.max(base,breakEven,p.peakBid-1.5*p.atr):base;
  return {stop,target,breakEven,trailing,loss:Math.max(0,p.basis-stop*paperNet)*p.amount};
}
function protectedExit(p,item,trail){
  p.peakBid=Math.max(p.peakBid??0,item.bid);
  const plan=protection(p,trail);
  if(plan.trailing&&item.bid<=plan.stop)return "İz süren stop";
  return positionExit({...item.technical,price:item.bid},p);
}
function paperSession(previous,now,equity){
  const day=PortfolioRisk.session(previous,now,equity);
  if(equity<=day.opening-limits.day)day.locked=true;
  return day;
}
function paperBudget(t,cash,holdings,changes,ask,trail){
  const existing=PortfolioRisk.budget(t,cash,holdings,changes);
  const left=limits.book-holdings.reduce((sum,p)=>sum+protection(p,trail).loss,0);
  const fill=ask*(1+paperSlip);
  const perUnit=protection({amount:1,basis:fill*(1+paperFee),atr:t.atr}).loss;
  if(!(left>0&&perUnit>0))return 0;
  return Math.min(existing,Math.floor(100*Math.min(limits.trade,left)*fill/perUnit)/100);
}
const multiPaperInitial = () => ({revision:0, enabled:true, checked:null, cash:100, positions:{}, marks:{}, orders:[], buys:0, sells:0, fees:0, realized:0, session:null, scan:null, failure:null});
async function multiPaperLoad(db) {
  const row = await db.prepare("SELECT revision, portfolio FROM white_paper WHERE workspace = ?").bind(multiPaperId).first();
  return row ? {...JSON.parse(row.portfolio), revision:row.revision} : multiPaperInitial();
}
async function multiPaperSave(db, current, next,guard=null) {
  const {revision, ...state} = next;
  const payload = JSON.stringify(state);
  const query = current.revision ? db.prepare("UPDATE white_paper SET revision=revision+1, portfolio=?, updated_at=? WHERE workspace=? AND revision=? AND (? IS NULL OR COALESCE((SELECT revision FROM white_paper WHERE workspace=?),0)=?)").bind(payload,Date.now(),multiPaperId,current.revision,guard,controlId,guard)
  : db.prepare("INSERT INTO white_paper (workspace,revision,portfolio,updated_at) SELECT ?,1,?,? WHERE ? IS NULL OR COALESCE((SELECT revision FROM white_paper WHERE workspace=?),0)=? ON CONFLICT(workspace) DO NOTHING").bind(multiPaperId,payload,Date.now(),guard,controlId,guard);
  if (!(await query.run()).meta.changes) throw new ApiError("Sanal portföy başka bir istekle güncellendi.",409);
  return {...state,revision:current.revision+1};
}
function multiPaperStatus(s) {
  const positions = Object.entries(s.positions).map(([symbol,p])=>({...p,symbol,plan:protection(p),mark:s.marks[symbol]??null,value:(s.marks[symbol]??0)*p.amount*paperNet}));
  const equity = positions.every(p=>p.mark>0) ? s.cash+positions.reduce((n,p)=>n+p.value,0) : null;
  return {...s, limits:s.activeLimits??limits, positions, equity, unrealized:equity===null?null:positions.reduce((n,p)=>n+p.value-p.amount*p.basis,0)};
}
// Display valuation uses the same estimated exit cost as a simulated sale.
function paperQuoteStatus(state, quotes, quoteMode, quotedAt) {
  const status = multiPaperStatus(state);
  const positions = status.positions.map(position => {
    const bid = quotes[position.symbol];
    const mark = Number.isFinite(bid) && bid > 0 ? bid : null;
    const value = mark === null ? null : mark * position.amount * (1 - paperSlip) * (1 - paperFee);
    return {...position, mark, value, unrealized: value === null ? null : value - position.amount * position.basis};
  });
  const complete = positions.every(position => position.value !== null);
  return {
    ...status, positions, quoteMode, quotedAt, exitFactor: (1 - paperSlip) * (1 - paperFee),
    equity: complete ? state.cash + positions.reduce((sum, position) => sum + position.value, 0) : null,
    unrealized: complete ? positions.reduce((sum, position) => sum + position.unrealized, 0) : null,
  };
}

async function livePaperStatus(state) {
  const symbols = Object.keys(state.positions);
  if (!symbols.length) return paperQuoteStatus(state, {}, "empty", null);
  try {
    const url = new URL("/api/v3/ticker/bookTicker", marketOrigin);
    url.searchParams.set("symbols", JSON.stringify(symbols));
    const rows = await SpotExchange.read(url,{timeout:5000,attempts:1});
    if (!Array.isArray(rows)) throw new Error("Spot fiyat biçimi geçersiz.");
    const quotes = Object.fromEntries(rows.filter(row => symbols.includes(row.symbol))
      .map(row => [row.symbol, Number(row.bidPrice)]));
    if (symbols.some(symbol => !Number.isFinite(quotes[symbol]) || quotes[symbol] <= 0)) {
      throw new Error("Spot alış fiyatı eksik.");
    }
    return paperQuoteStatus(state, quotes, "live", Date.now());
  } catch {
    const lastScanPrice = state.scan?.quotedAt ?? state.scan?.capturedAt ?? state.lastSuccess ?? null;
    return paperQuoteStatus(state, state.marks, "stale", lastScanPrice);
  }
}
// Only trusted server settings can select the live policy. Historical studies retain their original rules.
function multiPaperStep(current,scan,now,{trail=false,smoothing="simple",legacy=false,policy=null,control=null}={}) {
  const latest=Math.floor(now/autoHour)*autoHour-autoHour;
  if (!current.enabled || (current.checked!==null && current.checked>=latest)) return current;
  if (Math.floor(scan?.capturedAt/autoHour)!==Math.floor(now/autoHour)) throw new ApiError("Sanal tarama dönemi uyuşmuyor.",422);
  if(scan.multiFrame===true&&(!Number.isSafeInteger(scan.quotedAt)||scan.quotedAt<scan.capturedAt||now-scan.quotedAt>60000||scan.quotedAt-now>5000))throw new ApiError("Çoklu tarama canlı fiyatı eski.",422);
  const {evaluated,stats}=evaluateAuto(scan,now);
  if (stats.invalid || scan.complete!==true || scan.eligible<1 || Object.values(stats.excluded).reduce((n,v)=>n+v,scan.eligible)!==scan.universe ||
      scan.markets.length<scan.eligible || !evaluated.has(autoSymbol) || Object.keys(current.positions).some(k=>!evaluated.has(k))) throw new ApiError("Eksik veya geçersiz sanal piyasa verisi.",422);
  const s=structuredClone(current);
  if(policy)s.journal??=TradeJournal.seed(current.orders);
  s.marks=Object.fromEntries([...evaluated].map(([k,v])=>[k,v.bid]));
  const checkDay=legacy||policy?PortfolioRisk.session:paperSession;
  const equity=()=>s.cash+Object.entries(s.positions).reduce((n,[k,p])=>n+s.marks[k]*p.amount*(legacy?1:paperNet),0);
  s.session=checkDay(s.session,now,equity());
  const sold=new Set();
  const record=(symbol,side,price,amount,fee,reason,realized=null,partial=false,snap=null)=>{
    const id="paper-"+latest+"-"+symbol+"-"+side;
    const order={id,symbol,side,price,amount,partial,filled:amount,remaining:0,status:"closed",type:"market",
      fee,cost:price*amount,cashAfter:s.cash,reason,realized,time:now,executedAt:now,
      quotedAt:scan.quotedAt??scan.capturedAt,candle:latest+autoHour};
    if(s.orders.some(o=>o.id===id)||![price,amount,fee,s.cash,order.cost].every(Number.isFinite)||
       price<=0||amount<=0||fee<0||s.cash<0)throw new ApiError("Sanal işlem kaydı tutarsız.",409);
    if(policy){order.journalSnapshot=snap;TradeJournal.apply(s.journal,order,snap);}
    s.orders.unshift(order);
    s.fees+=fee;
  };
  for(const [symbol,p] of Object.entries(s.positions)) {
    const item=evaluated.get(symbol);
    if(policy){p.protect??=Quant.plan(p.basis,p.atr,policy);TradeJournal.observe(s.journal,symbol,item.bid,now);}
    const netProfit=p.amount*(item.bid*paperNet-p.basis);
    let action;
    if(policy){
      action=Quant.manage(p,item.bid,item.technical.exit||item.q?.exit);
      if(netProfit>=paperProfitTarget&&(!action?.reason||action.fraction<1))
        action={reason:"Net kâr hedefi 1 USDT",fraction:1};
    }else{
      const reason=protectedExit(p,item,trail);
      if(netProfit>=paperProfitTarget&&(!reason||reason==="ATR kâr al"))
        action={reason:"Net kâr hedefi 1 USDT",fraction:1};
      else if(reason)action={reason,fraction:1};
    }
    if(!action?.reason) continue;
    const partial=action.fraction<1,amount=p.amount*action.fraction;
    const price=item.bid*(1-paperSlip), gross=price*amount, fee=gross*paperFee;
    const realized=gross-fee-amount*p.basis;
    s.cash+=gross-fee; s.realized+=realized; s.sells++;
    if(partial){p.amount-=amount;p.protect.partial=true;}else delete s.positions[symbol];
    sold.add(symbol);
    record(symbol,"SELL",price,amount,fee,action.reason,realized,partial,policy?TradeJournal.snapshot(item.q,p.strategies,action.reason,p.protect,now,{...item,breadth:scan.breadth}):null);
  }
  const rejects={score:0,signal:0,riskOff:0,quality:0,price:0,risk:0,cost:0,fastMissing:0};
  const counts={classic:0,momentum:0,breakout:0,pullback:0}, matches=[];
  const multi=scan.multiFrame===true;
  let fastEvaluated=0;
  const decisions=[];
  const candidates=[...evaluated.values()].map(item=>{
    if(!multi)return item;
    const signal=MultiStrategy.evaluate(item.technical,item.fastRows,scan.capturedAt,smoothing);
    if(!signal){rejects.fastMissing++;return {...item,technical:{...item.technical,entry:false},fastMissing:true};}
    fastEvaluated++;
    for(const key of Object.keys(counts))if(signal.flags[key]&&signal.feasible)counts[key]++;
    return {...item,technical:{...item.technical,entry:signal.chosen.length>0&&signal.feasible,price:signal.price,score:signal.score,reasons:signal.reasons},strategies:signal.chosen,review:signal.review};
  }).map(item=>{
    if(!policy)return item;
    const q=item.q,meets=q?.ready&&!q.exit&&q.score>=policy.threshold;
    if(!meets&&item.technical.entry&&!s.positions[item.symbol]&&!sold.has(item.symbol))rejects.score++;
    const line={symbol:item.symbol,score:q?.score??null,trend:q?.trend??null,fvg:q?.fvg??null,
      reasons:q?.reasons??[],time:now,outcome:!q?"history":!q.ready?"quality":q.exit?"exit":!meets?"score":
      item.fastMissing?"missing":!item.technical.entry?"setup":"candidate"};
    if(s.positions[item.symbol])line.outcome="holding";
    if(sold.has(item.symbol))line.outcome="sold";
    decisions.push(line);
    return {...item,line,filtered:!meets&&item.technical.entry,technical:{...item.technical,entry:!!meets&&item.technical.entry,
      score:q?.score??0,reasons:[...item.technical.reasons,"Skor "+(q?.score??0)+"/100"]}};
  }).sort((a,b)=>b.technical.score-a.technical.score||b.volume-a.volume||a.symbol.localeCompare(b.symbol));
  if(multi&&fastEvaluated===0)throw new ApiError("5/15 dakikalık hiçbir mum doğrulanamadı.",422);
  if(multi)stats.signals=candidates.filter(x=>x.technical.entry).length;
  for(const item of candidates) {
    const {symbol,technical:t}=item;
    if(item.fastMissing) continue;
    if(!t.entry){
      if(!item.filtered&&!s.positions[symbol] && !sold.has(symbol)) rejects.signal++;
      continue;
    }
    const decision = {symbol, strategies:item.strategies ?? ["classic"], score:t.score,review:item.review};
    matches.push(decision);
    if(s.positions[symbol] || sold.has(symbol)){
      decision.outcome = s.positions[symbol] ? "holding" : "soldThisScan";
      continue;
    }
    const reject = (outcome, count) => {
      decision.outcome = outcome;
      rejects[count]++;
    };
    if(stats.riskOff || checkDay(s.session,now,equity()).locked){
      reject(stats.riskOff ? "marketRisk" : "dailyLoss", "riskOff");
      continue;
    }
    if(item.volume<1e6 || item.ask/item.bid>1.004){reject("liquidity","quality");continue;}
    if(Math.abs(item.ask/t.price-1)> (multi ? .006 : .025)){reject("priceMoved","price");continue;}
    if(multi){
      // Evaluate a 3 ATR move from current executable bid, not from a higher fill.
      const basis=item.ask*(1+paperSlip)*(1+paperFee);
      const netExit=(item.bid+3*t.atr)*(1-paperSlip)*(1-paperFee);
      decision.netMove=netExit/basis-1;
      decision.breakEven=basis/((1-paperSlip)*(1-paperFee));
      if(!Number.isFinite(decision.netMove)||decision.netMove<=0){reject("cost","cost");continue;}
    }
    const holdings=Object.entries(s.positions).map(([k,p])=>({...p,changes:PortfolioRisk.returns(evaluated.get(k).rows)}));
    const changes = PortfolioRisk.returns(item.rows);
    let budget=legacy?PortfolioRisk.budget(t,s.cash,holdings,changes):paperBudget(t,s.cash,holdings,changes,item.ask,trail);
    if(policy){
      const open=holdings.reduce((n,p)=>n+protection(p).loss,0);
      const blocked=holdings.length>=5||holdings.some(p=>PortfolioRisk.correlated(p.changes,changes));
      budget=blocked?0:Quant.size(equity(),s.cash,item.ask,t.atr,policy,open);
    }
    if(budget<5||budget*(1+paperFee)>s.cash){
      const outcome = holdings.length >= 5 ? "positionLimit" :
        s.cash < 5.01 ? "cashLimit" :
        holdings.some(position => PortfolioRisk.correlated(position.changes, changes)) ? "correlation" : "riskBudget";
      reject(outcome,"risk");
      continue;
    }
    decision.outcome = "bought";
    decision.budget = budget;
    const price=item.ask*(1+paperSlip), fee=budget*paperFee, amount=budget/price;
    s.cash-=budget+fee; s.positions[symbol]={peakBid:item.bid,amount,basis:(budget+fee)/amount,atr:t.atr,strategies:item.strategies??["classic"]}; s.buys++;
    if(policy)s.positions[symbol].protect=Quant.plan(s.positions[symbol].basis,t.atr,policy);
    record(symbol,"BUY",price,amount,fee,t.reasons.join(" · "),null,false,policy?TradeJournal.snapshot(item.q,item.strategies??["classic"],t.reasons.join(" · "),s.positions[symbol].protect,now,{...item,breadth:scan.breadth}):null);
    if(policy)TradeJournal.observe(s.journal,symbol,item.bid,now);
  }
  // Reconcile cash, cost basis and realized P/L against the prior ledger, including legacy positions.
  const bookValue=v=>v.cash+Object.values(v.positions).reduce((n,p)=>n+p.basis*p.amount,0)-v.realized;
  const drift=bookValue(s)-bookValue(current);
  if(!Number.isFinite(drift)||Math.abs(drift)>1e-7)throw new ApiError("Sanal bakiye mutabakatı başarısız.",409);
  s.session=checkDay(s.session,now,equity());
  if(policy){
    const byPair=new Map(matches.map(m=>[m.symbol,m]));
    for(const line of decisions)if(byPair.has(line.symbol)&&line.outcome!=="sold")line.outcome=byPair.get(line.symbol).outcome;
    s.decisions=decisions.sort((a,b)=>Number(byPair.has(b.symbol))-Number(byPair.has(a.symbol))||b.score-a.score);
    s.history=[...(s.history??[]),{time:latest+autoHour,equity:equity(),quotedAt:scan.quotedAt}].slice(-1000);
    s.activeLimits={trade:equity()*policy.risk/100,book:equity()*.03,day:s.session.opening*.03};
    s.policy=policy;
  }
  s.checked=latest;s.lastSuccess=now;s.failure=null;s.scan={...stats,rejects,mode:multi?"multi":"classic",quotedAt:scan.quotedAt??null,fastEvaluated,strategies:counts,candidates:matches.sort((a,b)=>b.score-a.score).slice(0,20)};s.orders=s.orders.slice(0,200);
  s.marks=Object.fromEntries(Object.keys(s.positions).map(k=>[k,s.marks[k]]));
  return s;
}
async function multiPaperTick(env,scan) {
  const db=database(env), current=await multiPaperLoad(db);
  try {
    const latest=Math.floor(Date.now()/autoHour)*autoHour-autoHour;
    if (!current.enabled || current.checked===latest) return multiPaperStatus(current);
    if ((await loadCloud(db)).state.last!==latest) throw new ApiError("BTC bulut kapanışı güncel değil.",409);
    const c=await allowTrading(db);
    if(!scan?.multiFrame||!scan.markets?.every(m=>m.rows?.length===240))throw new ApiError("Çoklu tarama için 240 saatlik mum gerekiyor.",422);
    const next=multiPaperStep(current,scan,Date.now(),{policy:c.settings});
    await allowTrading(db,c.epoch);
    return multiPaperStatus(next===current?current:await multiPaperSave(db,current,next,c.revision));
  } catch(error) {
    if(error instanceof ApiError && ![409,423].includes(error.status)) await multiPaperSave(db,current,{...current,failure:{time:Date.now(),reason:error.message}});
    throw error;
  }
}
