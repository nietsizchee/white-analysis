// shared-demo:start
const autoSymbol = "BTCUSDT";
const autoMaxPositions = 5;
const autoHour = 3_600_000;
const autoId = "btc-spot";
// Binance admits one-character and non-Latin asset codes. Orders still require
// the live Testnet catalogue; only letters and digits may form a symbol.
const assetCode = /^[\p{Lu}\p{Lo}0-9]{1,30}$/u;
const pairCode = /^[\p{Lu}\p{Lo}0-9]{1,30}USDT$/u;


// shared-demo:end
async function autoLoad(db) {
  const row = await db.prepare("SELECT revision, state FROM white_testnet_auto WHERE id = ?").bind(autoId).first();
  const state = row ? { revision: row.revision, ...JSON.parse(row.state) } :
    { revision: 0, enabled: false, checked: null, quantity: 0, residual: 0, pending: null, lastOrder: null };
  state.positions ??= state.quantity ? { [autoSymbol]: { amount: state.quantity, basis: null, atr: null } } : {};
  state.dust ??= state.residual ? { [autoSymbol]: state.residual } : {};
  state.recentOrders ??= state.lastOrder ? [{ symbol: autoSymbol, ...state.lastOrder }] : [];
  state.ledger ??= { since: null, buys: 0, sells: 0, realized: 0, knownSells: 0,
    unpricedSells: 0, fees: {} };
  return state;
}

async function autoSave(db, current, change) {
  const { revision, ...state } = { ...current, ...change };
  const serialized = JSON.stringify(state);
  const query = revision ?
    db.prepare("UPDATE white_testnet_auto SET state = ?, revision = revision + 1 WHERE id = ? AND revision = ?").bind(serialized, autoId, revision) :
    db.prepare("INSERT INTO white_testnet_auto (id, revision, state) VALUES (?, 1, ?) ON CONFLICT(id) DO NOTHING").bind(autoId, serialized);
  if (!(await query.run()).meta.changes) throw new ApiError("Otomatik Testnet durumu değişti. Yenileyip tekrar dene.", 409);
  return { revision: revision + 1, ...state };
}

// shared-demo:start
function valuation(state, marks) {
  let cost = 0, value = 0;
  let known = true, priced = true;
  const positions = Object.entries(state.positions).map(([symbol, item]) => {
    const mark = marks?.[symbol];
    if (!(mark > 0)) priced = false;
    if (!(item.basis > 0)) known = false;
    cost += (item.basis ?? 0) * item.amount;
    value += (mark ?? 0) * item.amount;
    return { symbol, quantity: item.amount, basis: item.basis, mark,
      stop: item.protect?.stop??(item.basis && item.atr ? item.basis - 2 * item.atr : null),
      target: item.protect?(item.protect.partial?item.protect.final:item.protect.target):(item.basis && item.atr ? item.basis + 3 * item.atr : null) };
  });
  const cash = known ? PortfolioRisk.capital + state.ledger.realized - cost - (state.dustCost ?? 0) : null;
  return { positions, cash, equity: priced && known ? cash + value : null,
    unrealized: priced && known ? value - cost : null };
}

function autoStatus(state) {
  const { enabled, checked, positions, dust, pending, lastOrder, note, recentOrders, scan, ledger } = state;
  return {
    enabled, deviceMode: Boolean(state.deviceId), checked: scan ? checked : null,
    skipped: state.skipThrough === Math.floor(Date.now() / autoHour) * autoHour - autoHour, quantity: positions[autoSymbol]?.amount ?? 0, residual: dust[autoSymbol] ?? 0,
    ...valuation(state, state.marks), markedAt: state.markedAt, session: state.session,
    lastSuccess: state.lastSuccess, failure: state.failure, dustCost: state.dustCost ?? 0,
    nextRun: Math.floor(Date.now() / autoHour) * autoHour + 420000 +
      (Date.now() % autoHour >= 420000 ? autoHour : 0),
    dust, pending: pending?.side ?? null, pendingSymbol: pending?.symbol ?? (pending ? autoSymbol : null),
    lastOrder, recentOrders, ledger, scan: scan ?? null, note: note ?? null,
  };
}


// shared-demo:end
async function autoEncryptionKey(env) {
  if (!env.WHITE_TESTNET_VAULT_KEY) throw new ApiError("Otomatik Testnet anahtar kasası hazır değil.", 503);
  const bytes = Uint8Array.from(atob(env.WHITE_TESTNET_VAULT_KEY), ch => ch.charCodeAt(0));
  if(bytes.byteLength!==32)throw new ApiError("Kasa için 256 bitlik anahtar gerekiyor.",503);
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function autoSeal(env, credentials) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = new TextEncoder().encode(JSON.stringify(credentials));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await autoEncryptionKey(env), body));
  return { iv: btoa(String.fromCharCode(...iv)), data: btoa(String.fromCharCode(...encrypted)) };
}

async function autoUnseal(env, state) {
  const { iv, data } = state.sealed;
  const bytes = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
  const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(iv) }, await autoEncryptionKey(env), bytes(data));
  return JSON.parse(new TextDecoder().decode(clear));
}

function canReplaceTestnetKey(current) {
  return !current.pending && !Object.keys(current.positions ?? {}).length &&
    !Object.values(current.dust ?? {}).some(n => n > 0);
}

async function savedTestnetAccess(env, current) {
  if (current.sealed) return autoUnseal(env, current);
  return testnetCredentials(undefined, env);
}

async function saveTestnetConnection(env, db, current, credentials) {
  const access = testnetCredentials(credentials, env);
  if (current.sealed) {
    const prior = await autoUnseal(env, current);
    if (prior.BINANCE_TESTNET_KEY === access.BINANCE_TESTNET_KEY &&
        prior.BINANCE_TESTNET_SECRET === access.BINANCE_TESTNET_SECRET) {
      await verifyTestnetAccount(access);
      return current;
    }
  }
  if (!canReplaceTestnetKey(current)) {
    throw new ApiError("Açık pozisyon, artık bakiye veya bekleyen emir varken anahtar değiştirilemez.", 409);
  }
  await verifyTestnetAccount(access);
  const sealed = await autoSeal(env, {
    BINANCE_TESTNET_KEY: access.BINANCE_TESTNET_KEY,
    BINANCE_TESTNET_SECRET: access.BINANCE_TESTNET_SECRET,
  });
  return autoSave(db, current, { sealed,
    skipThrough: Math.floor(Date.now() / autoHour) * autoHour - autoHour,
    note: "Testnet anahtarı şifreli kasaya kaydedildi; portföy kayıtları korunuyor." });
}

async function verifyTestnetAccount(access) {
  const account = await testnetCall(access, "GET", "/api/v3/account", { omitZeroBalances: "true" });
  if (account.canTrade !== true || !Array.isArray(account.balances)) {
    throw new ApiError("Testnet hesap yetkisi doğrulanamadı.", 409);
  }
}

async function forgetTestnetConnection(db, current) {
  if (!canReplaceTestnetKey(current)) throw new ApiError("Açık pozisyon, artık bakiye veya bekleyen emir varken anahtar kaldırılamaz.", 409);
  if (!current.sealed && !current.enabled) return current;
  return autoSave(db, current, { enabled: false, sealed: null, note: "Kayıtlı Testnet anahtarı kaldırıldı." });
}

async function autoConfigure(request, env, db, current) {
  const { enabled, credentials, rotate } = await request.json();
  if (current.deviceId && (enabled || rotate)) throw new ApiError("Önce cihaz modunu kapat.", 409);
  if (rotate === true) {
    if (current.pending || Object.keys(current.positions).length || Object.values(current.dust).some(n => n > 0)) {
      throw new ApiError("Açık pozisyon, artık bakiye veya bekleyen emir varken anahtar değiştirilemez.", 409);
    }
    if (!credentials) throw new ApiError("Yeni Testnet anahtar çiftini önce bağla.", 400);
    const access = testnetCredentials(credentials, env);
    const account = await testnetCall(access, "GET", "/api/v3/account", { omitZeroBalances: "true" });
    if (account.canTrade !== true) throw new ApiError("Testnet anahtarı demo işlem yapmaya yetkili değil.", 409);
    return autoSave(db, current, { sealed: await autoSeal(env, {
      BINANCE_TESTNET_KEY: access.BINANCE_TESTNET_KEY, BINANCE_TESTNET_SECRET: access.BINANCE_TESTNET_SECRET,
    }), skipThrough: Math.floor(Date.now() / autoHour) * autoHour - autoHour,
      note: "Yeni Testnet anahtarı doğrulandı; portföy kayıtları korunuyor." });
  }
  if (enabled === false) {
    if (!current.enabled) return current;
    return autoSave(db, current, { enabled: false });
  }
  await allowTrading(db);
  if (enabled !== true) throw new ApiError("Otomatik Testnet ayarı geçersiz.");
  if (current.enabled) return current;
  if (current.pending || Object.keys(current.positions).length) {
    if (!current.sealed) throw new ApiError("Önce önceki Testnet işleminin durumunu kontrol et.", 409);
    return autoSave(db, current, { enabled: true, skipThrough: Math.floor(Date.now() / autoHour) * autoHour - autoHour });
  }
  const access = credentials === undefined ? await savedTestnetAccess(env, current) : testnetCredentials(credentials, env);
  const account = await testnetCall(access, "GET", "/api/v3/account", { omitZeroBalances: "true" });
  if (account.canTrade !== true) throw new ApiError("Testnet anahtarı demo işlem yapmaya yetkili değil.", 409);
  return autoSave(db, current, { enabled: true, sealed: await autoSeal(env, {
    BINANCE_TESTNET_KEY: access.BINANCE_TESTNET_KEY,
    BINANCE_TESTNET_SECRET: access.BINANCE_TESTNET_SECRET,
  }), skipThrough: Math.floor(Date.now() / autoHour) * autoHour - autoHour, note: null });
}

// The owner selects one execution location. No secret, trade or signed request
// crosses this boundary. The browser owns its own local demo ledger.
async function deviceMode(db, current, {action, deviceId}) {
  if (!/^[a-f0-9-]{36}$/.test(deviceId ?? "") || !["claim","check","release","reset"].includes(action))
    throw new ApiError("Cihaz seçimi geçersiz.", 400);
  if(action==="claim"&&typeof allowTrading==="function")await allowTrading(db);
  const mine = current.deviceId === deviceId;
  if (action === "check") return {active:mine && !current.enabled, occupied:Boolean(current.deviceId)};
  if (action === "reset" && current.deviceId && !mine) {
    await autoSave(db,current,{deviceId:null,enabled:false,note:"Önceki cihaz durduruldu."});
    return {active:false};
  }
  if (current.deviceId && !mine) throw new ApiError("Testnet başka bir cihazda etkin.", 409);
  if (action === "release") {
    if (mine) await autoSave(db,current,{deviceId:null, enabled:false,note:"Cihaz modu kapatıldı."});
    return {active:false};
  }
  if (!canReplaceTestnetKey(current)) throw new ApiError("Bekleyen emir veya açık Testnet pozisyonu varken cihaz değiştirilemez.",409);
  if (!mine) await autoSave(db,current,{deviceId,enabled:false, note:"Cihaz modu seçildi. Sunucuda demo işlemler durduruldu."});
  return {active:true};
}

async function autoCheck(env, current) {
  const check = async task => {
    try { await task(); return { ok: true }; }
    catch (error) { return { ok: false, reason: error instanceof ApiError ? error.message : "Testnet bağlantısı doğrulanamadı." }; }
  };
  const [market, account] = await Promise.all([
    check(async () => {
      const catalog = await testnetPublic("/api/v3/exchangeInfo", { permissions: "SPOT" });
      if (!Array.isArray(catalog.symbols) || !catalog.symbols.length) throw new ApiError("Testnet kataloğu boş.", 502);
    }),
    check(async () => {
      if (!current.sealed) throw new ApiError("Kayıtlı otomatik Testnet anahtarı yok.", 400);
      const access = await autoUnseal(env, current);
      const account = await testnetCall(access, "GET", "/api/v3/account", { omitZeroBalances: "true" });
      if (account.canTrade !== true || !Array.isArray(account.balances)) throw new ApiError("Testnet hesap yetkisi doğrulanamadı.", 409);
    }),
  ]);
  return { market, account, checkedAt: Date.now() };
}

// shared-demo:start
function marketSellAmount(quantity, info) {
  if (!info || !Number.isInteger(info.baseAssetPrecision) || info.baseAssetPrecision < 0 ||
      info.baseAssetPrecision > 8) throw new ApiError("Testnet miktar kuralı doğrulanamadı.", 502);
  const scale = 10 ** info.baseAssetPrecision;
  const filters = info.filters.filter(f => ["LOT_SIZE", "MARKET_LOT_SIZE"].includes(f.filterType));
  if (!filters.length) throw new ApiError("Testnet miktar kuralı bulunamadı.", 502);
  const steps = filters.map(f => Math.round(Number(f.stepSize) * scale)).filter(n => n > 0);
  const gcd = (a, b) => b === 0 ? a : gcd(b, a % b);
  const increment = steps.reduce((lcm, step) => lcm / gcd(lcm, step) * step, 1);
  const cap = Math.min(quantity, ...filters.map(f => Number(f.maxQty) || Infinity));
  const units = Math.floor(Math.floor(cap * scale + 1e-6) / increment) * increment;
  const minimum = Math.max(1, ...filters.map(f => Math.ceil(Number(f.minQty) * scale)));
  if (units < minimum) return null;
  return (units / scale).toFixed(info.baseAssetPrecision);
}


// shared-demo:end
async function testnetPublic(path, query) {
  const url = new URL(path, testnetOrigin);
  url.search = new URLSearchParams(query);
  try{return await SpotExchange.read(url,{attempts:2,timeout:7500});}
  catch(error){throw upstream(error);}
}

// shared-demo:start
async function autoSettle(db, current, access, place = false) {
  const pending = current.pending;
  const symbol = pending.symbol ?? autoSymbol;
  let order;
  try {
    order = place ?
      await testnetCall(access, "POST", "/api/v3/order", {
        symbol, side: pending.side, type: "MARKET", newClientOrderId: pending.id,
        newOrderRespType: "FULL", ...pending.amount,
      }) :
      await testnetCall(access, "GET", "/api/v3/order", { symbol, origClientOrderId: pending.id });
  } catch (error) {
    if (place && error.beforeDispatch === true) {
      await autoSave(db,current,{pending:null,note:"Cihaz durdu. Emir gönderilmedi."});
      throw error;
    }
    // A transport failure is reconciled against the saved client ID before any new order.
    if (!place || ![-1013, -1021, -1022, -1102, -1111, -2010, -2015].includes(error.binanceCode)) throw error;
    const enabled = current.enabled && ![-1022, -2015].includes(error.binanceCode);
    return autoSave(db, current, { enabled, pending: null,
      note: symbol + " emri reddedildi (" + error.binanceCode + ")." });
  }
  if (!["FILLED", "EXPIRED", "EXPIRED_IN_MATCH", "REJECTED", "CANCELED"].includes(order.status)) return current;
  const amount = Number(order.executedQty ?? 0);
  const quote = Number(order.cummulativeQuoteQty ?? 0);
  if (!Number.isFinite(amount) || amount < 0 || (amount && (!Number.isFinite(quote) || quote <= 0 || order.orderId == null))) {
    throw new ApiError("Testnet gerçekleşen miktarı doğrulanamadı.", 502);
  }
  const fills = amount ? (order.fills?.length ? order.fills :
    await testnetCall(access, "GET", "/api/v3/myTrades", { symbol, orderId: String(order.orderId) })) : [];
  if (amount && (!Array.isArray(fills) || !fills.length || fills.some(fill =>
    !Number.isFinite(Number(fill.qty)) || Number(fill.qty) <= 0) ||
    Math.abs(fills.reduce((sum, fill) => sum + Number(fill.qty), 0) - amount) > Math.max(1e-8, amount * 1e-12))) {
    throw new ApiError("Testnet gerçekleşmeleri henüz doğrulanamadı.", 502);
  }
  const fees = Object.create(null);
  for (const fill of fills) {
    const asset = fill.commissionAsset;
    const fee = Number(fill.commission);
    if (!assetCode.test(asset ?? "") || fill.commission == null || !Number.isFinite(fee) || fee < 0) {
      throw new ApiError("Testnet komisyonu doğrulanamadı.", 502);
    }
    if (fee) fees[asset] = (fees[asset] ?? 0) + fee;
  }
  const base = symbol.slice(0, -4);
  const baseFee = fees[base] ?? 0;
  const quoteFee = fees.USDT ?? 0;
  const hasOtherFees = Object.keys(fees).some(asset => asset !== base && asset !== "USDT");
  const old = current.positions[symbol];
  const buy = pending.side === "BUY";
  const balance = Math.max(0, (old?.amount ?? 0) + (buy ? amount : -amount) - baseFee);
  if (!Number.isFinite(balance) || !Number.isFinite(quoteFee)) throw new ApiError("Testnet bakiyesi doğrulanamadı.", 502);
  const positions = { ...current.positions };
  if (balance) positions[symbol] = {
    amount: balance,
    basis: buy && amount ? ((old?.basis ?? 0) * (old?.amount ?? 0) + quote + quoteFee) / balance : old?.basis ?? null,
    atr: buy && amount ? pending.atr ?? null : old?.atr ?? null,
    unpricedCost: Boolean(old?.unpricedCost || (old && !Number.isFinite(old.basis)) || (buy && hasOtherFees)),
  };
  else delete positions[symbol];
  if(balance&&buy&&amount&&pending.policy&&positions[symbol].atr){
    positions[symbol].protect=Quant.plan(positions[symbol].basis,positions[symbol].atr,pending.policy);
  }else if(balance&&old?.protect){
    positions[symbol].protect={...old.protect,partial:old.protect.partial||!!(amount&&pending.partial)};
  }
  const removed = amount + baseFee;
  // Cost includes any base units consumed by the sale fee.
  const realized = !buy && amount && old && Number.isFinite(old.basis) &&
    removed <= old.amount + Math.max(1e-8, old.amount * 1e-12)
    ? quote - quoteFee - Math.min(removed, old.amount) * old.basis : null;
  const unpriced = realized !== null && Boolean(old.unpricedCost || hasOtherFees);
  const timestamp = order.updateTime ?? order.transactTime ?? order.time;
  const lastOrder = { symbol, orderId: String(order.orderId), side: pending.side, status: order.status,
    executedQty: amount, quoteAmount: quote, reason: pending.reason ?? null,
    averagePrice: amount ? quote / amount : null,
    slippage: amount && pending.reference ? (quote / amount / pending.reference - 1) * (buy ? 1 : -1) : null,
    timestamp: Number.isFinite(timestamp) ? timestamp : null, fees, realized, unpriced, partial:!buy&&balance>0 };
  const ledger = { ...current.ledger, fees: { ...current.ledger.fees } };
  if (amount) {
    ledger.since ??= lastOrder.timestamp ?? Date.now();
    if (buy) ledger.buys++;
    else {
      ledger.sells++;
      if (realized !== null) {
        ledger.realized += realized;
        ledger.knownSells++;
      }
      if (unpriced) ledger.unpricedSells++;
    }
    for (const [asset, fee] of Object.entries(fees)) ledger.fees[asset] = (ledger.fees[asset] ?? 0) + fee;
  }
  return autoSave(db, current, { positions, quantity: positions[autoSymbol]?.amount ?? 0, pending: null,
    lastOrder, ledger, recentOrders: [lastOrder, ...current.recentOrders].slice(0, 20),
    note: order.status === "FILLED" ? null : "Son emir " + order.status + " durumuyla kapandı." });
}

function evaluateAuto(scan, now) {
  if (!scan || !Number.isInteger(scan.capturedAt) || now - scan.capturedAt > 480_000 ||
      scan.capturedAt - now > 5_000 || !Array.isArray(scan.markets) || scan.markets.length > scan.universe ||
      !Number.isInteger(scan.universe) || scan.universe < scan.markets.length ||
      !Number.isInteger(scan.eligible) || scan.eligible < 0 || scan.eligible > scan.universe ||
      !Number.isFinite(scan.breadth) || scan.breadth < 0 || scan.breadth > 1) {
    throw new ApiError("Tarama güncel değil veya doğrulanamadı.", 422);
  }
  const evaluated = new Map();
  for (const item of scan.markets) {
    if (!pairCode.test(item?.symbol) || evaluated.has(item.symbol) ||
        ![item.bid, item.ask, item.volume].every(Number.isFinite) || item.bid <= 0 ||
        item.ask < item.bid || item.volume < 0) continue;
    const long=Array.isArray(item.rows)&&item.rows.length===240;
    const q=long?Quant.analyze(item.rows,Math.floor(now/autoHour)*autoHour):null;
    if(long&&!q)continue;
    const rows=long?item.rows.slice(-105).map(r=>[r[0],r[1],r[2],r[3],r[4],r[6]]):item.rows;
    const technical = Technical.evaluate(rows, now);
    if(technical&&rows.length===105)evaluated.set(item.symbol,{...item,rows,technical,q});
  }
  const bitcoin = evaluated.get(autoSymbol);
  const stats = { universe: scan.universe, eligible: scan.eligible, evaluated: evaluated.size,
    signals: [...evaluated.values()].filter(x => x.technical.entry).length,
    riskOff: !bitcoin?.technical.upperTrend && scan.breadth < .48 };
  stats.capturedAt = scan.capturedAt;
  stats.excluded = {};
  for (const key of ["testnet", "volume", "spread", "missing", "quality"]) {
    const n = scan.excluded?.[key];
    if (Number.isInteger(n) && n >= 0 && n <= scan.universe) stats.excluded[key] = n;
  }
  stats.invalid = scan.markets.length - evaluated.size;
  return { evaluated, stats };
}

function minimumNotional(info) {
  return Math.max(0, ...info.filters.map(filter =>
    (filter.filterType === "MIN_NOTIONAL" && filter.applyToMarket) ||
    (filter.filterType === "NOTIONAL" && filter.applyMinToMarket) ? Number(filter.minNotional) : 0));
}

function positionExit(signal, position) {
  if (!position?.basis || !position.atr) return signal.exit ? "Trend veya destek kırılımı" : null;
  if (signal.price <= position.basis - 2 * position.atr) return "ATR zarar durdur";
  if (signal.price >= position.basis + 3 * position.atr) return "ATR kâr al";
  return signal.exit ? "Trend veya destek kırılımı" : null;
}


// shared-demo:end
async function autoTick(env, scan) {
  try {
    const control=await allowTrading(database(env));
    return await runScan({...env,DB:env.DB,WHITE_TESTNET_VAULT_KEY:env.WHITE_TESTNET_VAULT_KEY,policy:control.settings,epoch:control.epoch}, scan);
  } catch (error) {
    const db = database(env);
    const current = await autoLoad(db);
    if (![409,423].includes(error.status)&&current.checked !== Math.floor(Date.now() / autoHour) * autoHour - autoHour) {
      const reason = error instanceof ApiError ? error.message : "Testnet bağlantısı veya veri işleme hatası";
      await autoSave(db, current, { ...([-2015, -1022].includes(error.binanceCode) ? { enabled: false } : {}), failure: { time: Date.now(), reason, sourceStatus:error.sourceStatus, retryAt:error.retryAt } });
    }
    throw error;
  }
}

// shared-demo:start
async function runScan(env, scan) {
  const db = database(env);
  let current = await autoLoad(db);
  if(current.failure?.retryAt>Date.now()){
    const e=new ApiError(current.failure.reason,current.failure.sourceStatus||502);
    e.sourceStatus=current.failure.sourceStatus;e.retryAt=current.failure.retryAt;throw e;
  }
  if (current.pending) {
    if (Date.now() - current.pending.started < 45_000) return current;
    current = await autoSettle(db, current, await autoUnseal(env, current));
    if (current.pending) return current;
  }
  if (!current.enabled || scan === undefined) return current;
  const now = Date.now();
  const latest = Math.floor(now / autoHour) * autoHour - autoHour;
  if (current.checked >= latest || current.skipThrough >= latest) return current;
  if (Math.floor(scan?.capturedAt / autoHour) !== Math.floor(now / autoHour)) {
    throw new ApiError("Tarama dönemi uyuşmuyor.", 422);
  }
  if ((await loadCloud(db)).state.last !== latest) throw new ApiError("Bulut kapanışı güncel değil.", 409);
  const cfg=env.policy;
  const { evaluated, stats } = evaluateAuto(scan, now);
  if(cfg&&(!Number.isSafeInteger(scan.quotedAt)||now-scan.quotedAt>60000||scan.quotedAt<scan.capturedAt||scan.quotedAt-now>5000))throw new ApiError("Güncel Spot fiyatı eksik.",422);
  if (cfg&&[...evaluated.values()].some(m=>!m.q))throw new ApiError("Testnet için 240 saatlik geçmiş gerekli.",422);
  if (stats.invalid || scan.complete !== true || scan.eligible < 1 ||
      Object.values(stats.excluded).reduce((total, n) => total + n, scan.eligible) !== scan.universe ||
      scan.markets.length < scan.eligible ||
      Object.keys(current.positions).some(symbol => !evaluated.has(symbol))) {
    throw new ApiError("Eksik veya geçersiz tarama verisi.", 422);
  }
  if (!evaluated.has(autoSymbol) || evaluated.size === 0) throw new ApiError("BTC piyasa rejimi doğrulanamadı.", 422);
  const access = await autoUnseal(env, current);
  if(env.DB){access.db=db;access.epoch=env.epoch;}
  // Fail before any signed request if Testnet time cannot be established.
  try{await SpotExchange.time(testnetOrigin,true);}catch(error){throw upstream(error);}
  const [catalog, book, account] = await Promise.all([
    testnetPublic("/api/v3/exchangeInfo", { permissions: "SPOT" }),
    testnetPublic("/api/v3/ticker/bookTicker", {}),
    testnetCall(access, "GET", "/api/v3/account", { omitZeroBalances: "true" }),
  ]);
  if (account.canTrade !== true || !Array.isArray(account.balances) || !Array.isArray(book) || !Array.isArray(catalog.symbols)) {
    throw new ApiError("Testnet işlem bilgileri doğrulanamadı.", 502);
  }
  const products = new Map(catalog.symbols.filter(x => x.status === "TRADING" && x.isSpotTradingAllowed &&
    x.quoteAsset === "USDT" && x.orderTypes?.includes("MARKET")).map(x => [x.symbol, x]));
  const quotes = new Map(book.map(x => [x.symbol, { bid: Number(x.bidPrice), ask: Number(x.askPrice) }]));
  const balances = new Map(account.balances.map(x => [x.asset, Number(x.free)]));
  const marks = {};
  for (const symbol of evaluated.keys()) {
    const bid = quotes.get(symbol)?.bid;
    if (Number.isFinite(bid) && bid > 0) marks[symbol] = bid;
  }
  const portfolio = valuation(current, marks);
  const session = portfolio.equity == null ? current.session : PortfolioRisk.session(current.session, now, portfolio.equity);
  const missingBalance = portfolio.positions.some(p => !(balances.get(p.symbol.slice(0, -4)) >= p.quantity * .99));
  stats.blocked = portfolio.equity == null ? "Eksik maliyet veya fiyat" :
    missingBalance ? "Testnet bakiyesi kayıtlarla uyuşmuyor" :
    session.locked ? "Günlük %3 kayıp sınırı" : null;
  const activeMarks = () => Object.fromEntries(Object.keys(current.positions).map(symbol => [symbol, marks[symbol]]));
  current = await autoSave(db, current, { session, markedAt: now, marks: activeMarks() });
  let available = Math.min(balances.get("USDT") ?? 0, portfolio.cash ?? 0);
  const exits = [];
  const notes=[];
  const entries = [];
  for (const [symbol, item] of evaluated) {
    const signal = item.technical;
    const holding = current.positions[symbol];
    if (holding) {
      const bid=quotes.get(symbol)?.bid;
      if(!(bid>0))continue;
      if(cfg&&holding.basis&&holding.atr){
        holding.protect??=Quant.plan(holding.basis,holding.atr,cfg);
        const action=Quant.manage(holding,bid,signal.exit||item.q?.exit);
        if(action)exits.push({symbol,item,...action,side:"SELL"});
      }else{
        const reason=positionExit(signal,holding);
        if(reason)exits.push({symbol,item,reason,side:"SELL"});
      }
    } else if ((!cfg||(item.q?.ready&&!item.q.exit&&item.q.score>=cfg.threshold))&&signal.entry && !stats.blocked && !stats.riskOff && item.volume >= 1_000_000 && (item.ask - item.bid) / item.bid <= .004) {
      entries.push({ symbol, item, reason: signal.reasons.join(" · ")+(item.q?" · Skor "+item.q.score+"/100":""), side: "BUY" });
    }
  }
  if(cfg){
    stats.signals=entries.length;
    stats.rejectedByScore=[...evaluated.values()].filter(x=>x.technical.entry&&(!x.q?.ready||x.q.score<cfg.threshold)).length;
    current=await autoSave(db,current,{positions:current.positions});
  }
  entries.sort((a, b) => (b.item.q?.score??b.item.technical.score) - (a.item.q?.score??a.item.technical.score) || b.item.volume - a.item.volume);
  const attempted = current.attemptHour === latest ? { ...current.attempted } : {};
  let operations = Object.keys(attempted).length;
  for (const { symbol, item, reason, side, fraction=1 } of [...exits, ...entries]) {
    if (!current.enabled || current.pending || operations >= 8) break;
    if (Date.now() - now > 45000) throw new ApiError("Testnet fiyatları yenilenmeli.", 409);
    if (Date.now() - scan.capturedAt > 480000 || Math.floor(Date.now() / autoHour) !== latest / autoHour + 1) {
      throw new ApiError("Tarama süresi aşıldı.", 409);
    }
    const info = products.get(symbol), quote = quotes.get(symbol);
    if (!info || attempted[symbol] || !Number.isFinite(quote?.ask) ||
        !(quote?.bid > 0 && quote?.ask >= quote?.bid)) continue;
    const notional = minimumNotional(info);
    let amount,partial=false;
    if (side === "SELL") {
      const held = current.positions[symbol].amount;
      const free = balances.get(info.baseAsset) ?? 0;
      let quantity = marketSellAmount(Math.min(held, free), info);
      if(cfg&&quantity&&Number(quantity)*quote.bid>=notional){
        try{
          const sell=n=>SpotRules.prepare(info,"SELL",quote.bid,null,Math.min(n,free)).quantity;
          quantity=sell(held);
          if(fraction<1){
            try{
              const first=sell(held*fraction);
              sell(held-Number(first));
              quantity=first;partial=true;
            }catch{ /* The full exit is the only executable lot. */ }
          }
        }catch{notes.push(symbol+" · Satış filtresi");continue;}
      }
      if (!quantity || Number(quantity) * quote.bid < notional) {
        if (!Number.isFinite(free) || free < held * .99 || !current.positions[symbol].basis) continue;
        const positions = { ...current.positions };
        delete positions[symbol];
        current = await autoSave(db, current, { positions, quantity: positions[autoSymbol]?.amount ?? 0,
          dustCost: (current.dustCost ?? 0) + held * current.positions[symbol].basis,
          dust: { ...current.dust, [symbol]: (current.dust[symbol] ?? 0) + held },
          note: symbol + " miktarı Testnet satış alt sınırının altında." });
        continue;
      }
      amount = { quantity };
    } else {
      const equity = valuation(current, activeMarks()).equity;
      if (equity == null || PortfolioRisk.session(session, now, equity).locked) break;
      if (Object.keys(current.positions).length >= autoMaxPositions || !info.quoteOrderQtyMarketAllowed ||
          (quote.ask - quote.bid) / quote.bid > .009 || Math.abs(quote.ask / item.ask - 1) > .02 ||
          Math.abs(item.ask / item.technical.price - 1) > .025) continue;
      const held = Object.entries(current.positions).map(([pair, position]) => ({
        ...position, changes: PortfolioRisk.returns(evaluated.get(pair).rows),
      }));
      let budget = PortfolioRisk.budget(item.technical, available, held, PortfolioRisk.returns(item.rows));
      if(cfg){
        const risk=held.reduce((n,p)=>n+Math.max(0,p.basis-(p.protect?.stop??0)*Quant.net)*p.amount,0);
        budget=Math.min(budget,Quant.size(equity,available,quote.ask,item.technical.atr,cfg,risk));
      }
      if (!Number.isFinite(budget) || budget < Math.max(5, notional * 1.006)) continue;
      try{amount=SpotRules.prepare(info,"BUY",quote.ask,budget).params;}
      catch{notes.push(symbol+" · Alış filtresi");continue;}
      if(Number(amount.quoteOrderQty)<5)continue;
      available -= Number(amount.quoteOrderQty) * 1.002;
    }
    // Avoid claiming a new order if an earlier request exhausted the quota or the book expired.
    if(Date.now()-now>60000||(cfg&&Date.now()-scan.quotedAt>60000)||Math.floor(Date.now()/autoHour)!==Math.floor(now/autoHour))
      throw new ApiError("Testnet fiyatı güncelliğini yitirdi.",409);
    try{await SpotExchange.time(testnetOrigin);}catch(error){throw upstream(error);}
    if(env.DB)await allowTrading(db,env.epoch);
    attempted[symbol] = true;
    operations++;
    current = await autoSave(db, current, { attemptHour: latest, attempted, scan: stats, pending: {
      id: "wa-auto-" + crypto.randomUUID().replaceAll("-", "").slice(0, 28),
      symbol, side, amount, reason, partial, policy:cfg, reference: side === "BUY" ? quote.ask : quote.bid, atr: item.technical.atr, started: Date.now(),
    } });
    current = await autoSettle(db, current, access, true);
    if (current.note && current.note.includes("reddedildi")) {
      throw new ApiError(current.note, 409);
    }
  }
  if (!current.enabled || current.pending) return current;
  const finalMarks = activeMarks();
  const finalEquity = valuation(current, finalMarks).equity;
  const finalSession = finalEquity == null ? session : PortfolioRisk.session(session, now, finalEquity);
  return autoSave(db, current, { session: finalSession, lastSuccess: Date.now(), failure: null, marks: finalMarks, checked: latest, scan: { ...stats, notes, buyCandidates: entries.length, exitCandidates: exits.length } });
}

// shared-demo:end
