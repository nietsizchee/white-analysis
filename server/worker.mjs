const sitePortfolio = "btc-hourly";
const marketOrigin = "https://data-api.binance.vision";
const testnetOrigin = "https://testnet.binance.vision";
const feeds = [
  { name: "CoinDesk", url: "https://www.coindesk.com/arc/outboundfeeds/rss/", host: "coindesk.com" },
  { name: "Cointelegraph", url: "https://cointelegraph.com/rss", host: "cointelegraph.com" },
];
const tags = {
  BTCUSDT: /\b(?:BTC|Bitcoin)\b/i, ETHUSDT: /\b(?:ETH|Ethereum)\b/i,
  SOLUSDT: /\b(?:SOL|Solana)\b/i, BNBUSDT: /\b(?:BNB|Binance)\b/i,
  XRPUSDT: /\b(?:XRP|Ripple)\b/i, ADAUSDT: /\b(?:ADA|Cardano)\b/,
};

class ApiError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function json(data, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

async function marketFetch(symbol) {
  if (!Object.hasOwn(WhiteAnalysis.assets, symbol)) throw new ApiError("Geçersiz işlem çifti.");
  const now=await SpotExchange.time();
  return WhiteAnalysis.marketCandles(await SpotExchange.rows(symbol),now);
}

function database(env) {
  if (!env.DB) throw new ApiError("Sunucu depolaması kullanılamıyor.", 503);
  return env.DB;
}

async function loadCloud(db) {
  const row = await db.prepare("SELECT revision, portfolio, updated_at FROM white_paper WHERE workspace = ?").bind(sitePortfolio).first();
  return row ? { revision: row.revision, ...JSON.parse(row.portfolio), lastUpdate: row.updated_at } :
    { revision: 0, state: WhiteAnalysis.initialState(), config: WhiteAnalysis.defaults, lastUpdate: null };
}

async function writeCloud(db, current, state, config, guard=null) {
  const saved = JSON.stringify({ state, config });
  const time = Date.now();
  const query = current.lastUpdate ?
    db.prepare("UPDATE white_paper SET revision = revision + 1, portfolio = ?, updated_at = ? WHERE workspace = ? AND revision = ? AND (? IS NULL OR COALESCE((SELECT revision FROM white_paper WHERE workspace=?),0)=?)")
      .bind(saved, time, sitePortfolio, current.revision, guard,controlId,guard) :
    db.prepare("INSERT INTO white_paper (workspace, revision, portfolio, updated_at) SELECT ?,1,?,? WHERE ? IS NULL OR COALESCE((SELECT revision FROM white_paper WHERE workspace=?),0)=? ON CONFLICT(workspace) DO NOTHING")
      .bind(sitePortfolio, saved, time,guard,controlId,guard);
  const result = await query.run();
  if (!result.meta.changes) throw new ApiError("Portföy başka bir istekle güncellendi. Tekrar deneyebilirsin.", 409);
  return { revision: current.revision + 1, state, config, lastUpdate: time };
}

async function cloudTick(env,supplied,context,book) {
  const db=database(env),control=await allowTrading(db),current=await loadCloud(db);
  const now=Date.now(),cutoff=Math.floor(now/autoHour)*autoHour;
  if(current.state.last===cutoff-autoHour)return current;
  if(current.state.last>cutoff-autoHour)throw new ApiError("Kayıtta ileri tarih var.",409);
  let recent;
  if(supplied!==undefined){
    try{recent=WhiteAnalysis.closedRows(supplied,now);if(recent.length<30)throw Error();}
    catch{throw new ApiError("BTC saatlik kapanışları doğrulanamadı.",422);}
  }
  if(!context){
    const at=await SpotExchange.time();
    context=recent?.length>=240?recent.slice(-240):await SpotExchange.rows(autoSymbol,"1h",240,cutoff-1);
    if(Math.floor(at/autoHour)*autoHour!==cutoff)throw new ApiError("Kapanış değişti.",409);
  }
  try{
    const bars=WhiteAnalysis.closedRows(context,now);
    if(bars.length!==240||recent?.slice(-240).some((r,i,a)=>[0,1,2,3,4,5,7].some(k=>Number(r[k])!==Number(bars.at(i-a.length)[k]))))throw Error();
  }catch{throw new ApiError("BTC analiz geçmişi uyuşmuyor.",422);}
  if(!book){
    const q=await SpotExchange.read(marketOrigin+"/api/v3/ticker/bookTicker?symbol=BTCUSDT");
    book={bid:+q.bidPrice,ask:+q.askPrice,at:await SpotExchange.time()};
  }
  const state=cloudDecision(current,context,Date.now(),control.settings,book);
  await allowTrading(db,control.epoch);
  return writeCloud(db,current,state,current.config,control.revision);
}

function unescapeXml(value) {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&#(x[\da-f]+|\d+);|&(amp|quot|apos|lt|gt);/gi, (raw, number, label) => {
    if (!number) return { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" }[label.toLowerCase()] ?? raw;
    const code = number[0].toLowerCase() === "x" ? parseInt(number.slice(1), 16) : Number(number);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : raw;
  }).replace(/<[^>]*>/g, "").trim();
}

async function readNews(feed) {
  const response = await fetch(feed.url, { signal: AbortSignal.timeout(8_000), redirect: "error" });
  if (!response.ok) throw new Error("Haber kaynağı erişilemiyor.");
  const xml = (await response.text()).slice(0, 1_000_000);
  return [...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].slice(0, 24).flatMap(([, item]) => {
    const field = name => unescapeXml(item.match(new RegExp("<" + name + "(?:\\s[^>]*)?>([\\s\\S]*?)<\\/" + name + ">", "i"))?.[1] ?? "");
    const title = field("title");
    const time = Date.parse(field("pubDate"));
    if (!title || !Number.isFinite(time)) return [];
    let url;
    try { url = new URL(field("link")); } catch { return []; }
    if (url.protocol !== "https:" || !(url.hostname === feed.host || url.hostname.endsWith("." + feed.host))) return [];
    url.search = "";
    return [{ title: title.slice(0, 205), time, url: url.href, source: feed.name,
      assets: Object.keys(tags).filter(symbol => tags[symbol].test(title)) }];
  });
}

async function news(url) {
  const symbol = url.searchParams.get("symbol") || "";
  if (symbol && !Object.hasOwn(tags, symbol)) throw new ApiError("Geçersiz işlem çifti.");
  const results = await Promise.allSettled(feeds.map(readNews));
  const available = results.filter(result => result.status === "fulfilled" && result.value.length);
  if (!available.length) throw new ApiError("Haber kaynaklarına şu anda ulaşılamıyor.", 502);
  const items = [...new Map(available.flatMap(result => result.value).map(item => [item.url, item])).values()]
    .filter(item => !symbol || item.assets.includes(symbol))
    .sort((a, b) => b.time - a.time).slice(0, 15);
  return { items, availableSources: available.length, totalSources: feeds.length, fetchedAt: Date.now() };
}

// Read-only diagnosis of the two documented Spot Testnet REST origins.
// Never include account information, raw response bodies or request headers.
const testnetHosts = [testnetOrigin, "https://api1.testnet.binance.vision"];
async function testnetHealth() {
  const routes = await Promise.all(testnetHosts.map(async origin => {
    const host = new URL(origin).hostname;
    const start = Date.now();
    try {
      const response = await fetch(origin + "/api/v3/time", {
        redirect: "error", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(6000)
      });
      const end = Date.now();
      const data = await response.json().catch(() => null);
      const validClock = Number.isSafeInteger(data?.serverTime) && end >= start && end - start < 4500 &&
        Math.abs(data.serverTime - (end + start) / 2) <= 15000;
      return {host, status:response.status, ok:response.ok && validClock,
        locationDenied:response.status === 451 && /restricted location|eligibility/i.test(data?.msg ?? "")};
    } catch { return {host, status:null, ok:false}; }
  }));
  return {routes, checkedAt: Date.now()};
}

function testnetConfigured(env) {
  return Boolean(env.BINANCE_TESTNET_KEY && env.BINANCE_TESTNET_SECRET);
}

function upstream(error){
  if(error instanceof ApiError)return error;
  if(error instanceof SpotExchange.ExchangeError){
    const message=error.httpStatus===451 && error.message.startsWith("Testnet") ?
      "Binance bu sunucudan Testnet erişimine izin vermiyor (HTTP 451). Cihaz bağlantısını ayrı kontrol edebilirsin." : error.message;
    const e=new ApiError(message,[418,429,451].includes(error.httpStatus)?error.httpStatus:502);
    e.sourceStatus=error.httpStatus;
    e.retryAt=error.retryAt;
    return e;
  }
  return new ApiError("Testnet bağlantısı kesildi. Emir durumu doğrulanmadan tekrarlanmaz.",502);
}
async function testnetCall(env,method,path,parameters){
  if(!["GET","POST"].includes(method)||!["/api/v3/account","/api/v3/myTrades","/api/v3/order","/api/v3/order/test"].includes(path))
    throw new ApiError("Geçersiz Testnet isteği.");
  for(let i=0;i<2;i++){
    try{
      const timestamp=await SpotExchange.time(testnetOrigin,i===1);
      return await signedTestnet(env,method,path,parameters,timestamp);
    }catch(error){
      const transient=error.binanceCode===-1021||[500,502,503,504].includes(error.sourceStatus)||error.name==="TimeoutError"||error instanceof TypeError;
      if(i||method!=="GET"||!transient)throw upstream(error);
      await new Promise(resolve=>setTimeout(resolve,400));
    }
  }
}
async function signedTestnet(env,method,path,parameters,timestamp) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(env.BINANCE_TESTNET_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const query = new URLSearchParams({ ...parameters, recvWindow: "5000", timestamp: String(timestamp) });
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(query.toString()));
  query.set("signature", [...new Uint8Array(signature)].map(byte => byte.toString(16).padStart(2, "0")).join(""));
  const url = new URL(path, testnetOrigin);
  const headers = { "X-MBX-APIKEY": env.BINANCE_TESTNET_KEY };
  if (method === "GET") url.search = query;
  if(method==="POST"&&env.db)await allowTrading(env.db,env.epoch);
  const response = await fetch(url, {
    method, headers, body: method === "POST" ? query : undefined,
    signal: AbortSignal.timeout(10_000), redirect: "error",
  });
  SpotExchange.status(testnetOrigin,response);
  if(response.status>=500){
    const e=new ApiError("Testnet kaynak HTTP "+response.status+". İşlem durumu doğrulanmalı.",502);
    e.sourceStatus=response.status;
    throw e;
  }
  let order;
  try { order = await response.json(); }
  catch { throw new ApiError("Testnet geçerli JSON döndürmedi (HTTP " + response.status + ").", 502); }
  if (!response.ok) {
    const code = Number(order.code);
    const message = code === -2015 ? "Binance -2015: Spot Testnet anahtarı, IP yetkisi veya izin reddedildi. Yeni HMAC Testnet anahtarını yetkili bağlantıda doğrula." :
      code === -1022 ? "Binance -1022: Testnet imzası reddedildi; HMAC anahtar çiftini kontrol et." :
      "Testnet isteği reddedildi. Binance kodu " + (Number.isInteger(code) ? code : response.status) + ".";
    const error = new ApiError(message, 502);
    error.binanceCode = code;
    throw error;
  }
  return order;
}

function requireTestnetUser(request, env) {
  if (!request.headers.get("oai-authenticated-user-id") && !env.PREVIEW) {
    throw new ApiError("Oturum açman gerekiyor.", 401);
  }
}

function testnetCredentials(value, env) {
  if (value === undefined && testnetConfigured(env)) return env;
  if (!value || !["key", "secret"].every(name =>
      typeof value[name] === "string" && /^[a-zA-Z0-9]{16,160}$/.test(value[name]))) {
    throw new ApiError("Binance Spot Testnet HMAC anahtarlarını kontrol et.", 400);
  }
  return { BINANCE_TESTNET_KEY: value.key, BINANCE_TESTNET_SECRET: value.secret };
}

async function testnetSession(request, env) {
  requireTestnetUser(request, env);
  const { credentials, forget } = await request.json();
  const db = database(env);
  const current = await autoLoad(db);
  if(current.deviceId) throw new ApiError("Cihaz modu seçili. Sunucudaki kayıt korunuyor.",409);
  if (forget === true) {
    await forgetTestnetConnection(db, current);
    return { connected: false, saved: false };
  }
  if (credentials !== undefined) {
    const updated = await saveTestnetConnection(env, db, current, credentials);
    return { connected: true, saved: Boolean(updated.sealed) };
  }
  await verifyTestnetAccount(await savedTestnetAccess(env, current));
  return { connected: true, saved: Boolean(current.sealed) };
}

async function testnetOrder(request, env) {
  requireTestnetUser(request, env);
  const { symbol, side, amount, kind, id, credentials } = await request.json();
  if ((await autoLoad(database(env))).deviceId) throw new ApiError("Cihaz modunda sunucu emri kapalı.",409);
  const control=await allowTrading(database(env));
  const vault = credentials === undefined ? await savedTestnetAccess(env, await autoLoad(database(env))) : testnetCredentials(credentials, env);
  const access={...vault,db:database(env),epoch:control.epoch};
  if (!Object.hasOwn(WhiteAnalysis.assets, symbol) || !["BUY", "SELL"].includes(side) ||
      typeof amount !== "number" || !Number.isFinite(amount) || amount < 5 || amount > 20 ||
      !["validate", "submit"].includes(kind) || typeof id !== "string" || !/^wa-[a-f0-9]{32}$/.test(id)) {
    throw new ApiError("Testnet emir bilgileri geçersiz.");
  }
  const [catalog,q]=await Promise.all([testnetPublic("/api/v3/exchangeInfo",{symbol}),testnetPublic("/api/v3/ticker/bookTicker",{symbol})]);
  let parameters;
  try{
    if(q.symbol!==symbol||!(+q.bidPrice>0&&+q.askPrice>=+q.bidPrice))throw Error("Fiyat doğrulanamadı.");
    const order=SpotRules.prepare(catalog.symbols.find(x=>x.symbol===symbol),side,side==="BUY"?q.askPrice:q.bidPrice,amount);
    parameters={symbol,side,type:"MARKET",...order.params,newClientOrderId:id};
  }catch(e){throw new ApiError(e.message,422);}
  if (kind === "validate") {
    await testnetCall(access, "POST", "/api/v3/order/test", parameters);
    return { mode: "validate" };
  }
  try{await SpotExchange.time(testnetOrigin);}catch(error){throw upstream(error);}
  const db = database(env);
  const claim = await db.prepare("INSERT INTO white_testnet (request_id,symbol,side,quote_amount) VALUES (?,?,?,?) ON CONFLICT(request_id) DO NOTHING")
    .bind(id, symbol, side, amount).run();
  let order;
  if (claim.meta.changes) {
    order = await testnetCall(access, "POST", "/api/v3/order", { ...parameters, newOrderRespType: "RESULT" });
  } else {
    const stored = await db.prepare("SELECT symbol,side,quote_amount,response FROM white_testnet WHERE request_id=?").bind(id).first();
    if (!stored || stored.symbol !== symbol || stored.side !== side || stored.quote_amount !== amount) throw new ApiError("Bu emir kimliği başka bir istek için kullanılmış.", 409);
    if (stored.response) return JSON.parse(stored.response);
    order = await testnetCall(access, "GET", "/api/v3/order", { symbol, origClientOrderId: id });
  }
  const result = { mode: "submit", orderId: String(order.orderId), status: order.status, executedQty: order.executedQty };
  await db.prepare("UPDATE white_testnet SET response = ? WHERE request_id = ?").bind(JSON.stringify(result), id).run();
  return result;
}

function publicTick(result) {
  const { state, lastUpdate } = result;
  return { lastUpdate, candle: state.last === null ? null : state.last + 3_600_000,
    count: state.count, equity: state.history?.at(-1)?.equity ?? state.cash };
}

async function mcp(request, env) {
  const message = await request.json();
  const { id, method, params } = message;
  const answer = result => json({ jsonrpc: "2.0", id, result });
  if (method === "server/discover") return answer({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, serverInfo: { name: "White Analysis", version: "3" } });
  if (method === "tools/list") return answer({ tools: [
    { name: "read_white_paper", description: "Read White Analysis's hosted BTC paper portfolio status.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
    { name: "update_white_paper", description: "Process the latest closed BTC/USDT candle in the site's virtual portfolio. Idempotent. No exchange order is submitted.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  ] });
  if (method === "tools/call" && ["read_white_paper", "update_white_paper"].includes(params?.name)) {
    try {
      const result = params.name === "update_white_paper" ? await cloudTick(env) : await loadCloud(database(env));
      return answer({ content: [{ type: "text", text: JSON.stringify(publicTick(result)) }] });
    } catch (error) {
      return answer({ isError: true, content: [{ type: "text", text: error instanceof ApiError ? error.message : "Sunucu güncellemeyi tamamlayamadı." }] });
    }
  }
  return json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (request.method === "GET" && Object.hasOwn(webAssets, path)) {
        const [type, body] = webAssets[path];
        return new Response(body, { headers: {
          "Content-Type": type, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'self'; connect-src 'self' https://data-api.binance.vision wss://data-stream.binance.vision https://testnet.binance.vision wss://ws-api.testnet.binance.vision; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; object-src 'none'",
        } });
      }
      if (request.method === "POST" && path === "/mcp") return await mcp(request, env);
      if (request.method === "POST" && path.startsWith("/api/")) {
        const origin = request.headers.get("Origin");
        if (request.headers.get("X-WA-Action") !== "1" || (origin && origin !== url.origin)) throw new ApiError("İstek doğrulanamadı.", 403);
      }
      if(request.method==="GET"&&path==="/api/journal"){
        const db=database(env),[paper,cloud]=await Promise.all([multiPaperLoad(db),loadCloud(db)]),now=Date.now();
        return json({version:"3.1",paper:TradeJournal.report(paper.journal??TradeJournal.seed(paper.orders),now),btc:TradeJournal.report(cloud.state.journal??TradeJournal.seed(cloud.state.trades),now)});
      }
      if(request.method==="GET"&&path==="/api/health")return json(await terminalHealth(env));
      if(request.method==="GET"&&path==="/api/market/series")return json(await marketSeries(url));
      if(request.method==="POST"&&path==="/api/control")return json(await setControl(request,env));
      if (request.method === "GET" && path === "/api/news") return json(await news(url));
      if (request.method === "GET" && path === "/api/cloud") return json(await loadCloud(database(env)));
      if (request.method === "POST" && ["/api/cloud/tick","/api/cron"].includes(path)) {
        if (Number(request.headers.get("Content-Length")) > 350_000) throw new ApiError("Mum verisi çok büyük.", 413);
        const raw = await request.text();
        if (raw.length > 350_000) throw new ApiError("Mum verisi çok büyük.", 413);
        let update;
        try { update = JSON.parse(raw || "{}"); }
        catch { throw new ApiError("Mum verisi okunamadı."); }
        return json(await cloudTick(env, update.rows,update.context,update.book));
      }
      if(request.method==="POST"&&path==="/api/cron/failure"){
        const db=database(env),c=await loadCloud(db),now=Date.now(),hour=Math.floor(now/autoHour)*autoHour-autoHour;
        const info=await request.json();
        if(c.state.last!==hour&&info.hour===hour&&!(await readControl(db)).halted){
          const reason=({limit:"Spot istek sınırı",access:"Spot erişimi kısıtlı",fetch:"Spot kapanışı alınamadı veya doğrulanamadı"})[info.code]||"BTC verisi eksik";
          await writeCloud(db,c,{...c.state,failure:{time:now,reason}},c.config);
        }
        return json({ok:true});
      }
      if (request.method === "POST" && path === "/api/cloud/settings") {
        const config = WhiteAnalysis.settings(await request.json());
        const db = database(env);
        const current = await loadCloud(db);
        return json(await writeCloud(db, current, current.state, config));
      }
      if (request.method === "GET" && path === "/api/paper/auto") {
        const state = await multiPaperLoad(database(env));
        if (url.searchParams.get("snapshot") === "1") return json(paperQuoteStatus(state, state.marks, "stale", state.scan?.quotedAt ?? state.lastSuccess));
        return json(url.searchParams.get("live") === "1" ? await livePaperStatus(state) : multiPaperStatus(state));
      }
      if (request.method === "POST" && path === "/api/paper/auto") {
        const body=await request.json();
        if(typeof body.enabled!=="boolean") throw new ApiError("Sanal mod ayarı geçersiz.");
        const db=database(env), current=await multiPaperLoad(db);
        if(body.enabled)await allowTrading(db);
        return json(multiPaperStatus(current.enabled===body.enabled?current:await multiPaperSave(db,current,{...current,enabled:body.enabled})));
      }
      if (request.method === "POST" && path === "/api/paper/auto/failure") {
        const db=database(env), current=await multiPaperLoad(db);
        const {hour}=await request.json();
        if(current.enabled && hour===Math.floor(Date.now()/autoHour)*autoHour-autoHour && current.checked!==hour)
          await multiPaperSave(db,current,{...current,failure:{time:Date.now(),reason:"Spot verisi alınamadı veya doğrulanamadı."}});
        return json({ok:true});
      }
      if (request.method === "POST" && path === "/api/paper/auto/tick") {
        if(Number(request.headers.get("Content-Length"))>18000000) throw new ApiError("Tarama verisi çok büyük.",413);
        const raw=await request.text();
        if(raw.length>18000000) throw new ApiError("Tarama verisi çok büyük.",413);
        let body; try {body=JSON.parse(raw);} catch {throw new ApiError("Tarama verisi geçersiz.");}
        return json(await multiPaperTick(env,body?.scan));
      }
      if (request.method === "GET" && path === "/api/testnet/auto/feed") {
        const auto = await autoLoad(database(env));
        return json({ enabled: auto.enabled, positions: Object.keys(auto.positions), pending: Boolean(auto.pending), checked: autoStatus(auto).checked,
          failure: auto.failure ?? null, lastSuccess: auto.lastSuccess ?? null, scan: auto.scan ?? null,
          activity: {
            buys: auto.ledger.buys, sells: auto.ledger.sells,
            earlierBuySeen: auto.recentOrders.some(order => order.side === "BUY" && order.executedQty > 0),
            earlierSellSeen: auto.recentOrders.some(order => order.side === "SELL" && order.executedQty > 0),
            recordedOrders: auto.recentOrders.length,
          } });
      }
      if (request.method === "POST" && path === "/api/testnet/auto/failure") {
        const { code, hour } = await request.json();
        const db = database(env);
        const current = await autoLoad(db);
        if (hour === Math.floor(Date.now() / autoHour) * autoHour - autoHour && current.checked !== hour) {
          const reason = code === "limit" ? "Binance istek sınırı" : "Piyasa verisi alınamadı veya saat farkı yüksek";
          await autoSave(db, current, { failure: { time: Date.now(), reason } });
        }
        return json({ ok: true });
      }
      if (request.method === "POST" && path === "/api/testnet/auto/tick") {
        if (Number(request.headers.get("Content-Length")) > 18_000_000) throw new ApiError("Tarama verisi çok büyük.", 413);
        const raw = await request.text();
        if (raw.length > 18_000_000) throw new ApiError("Tarama verisi çok büyük.", 413);
        let body;
        try { body = JSON.parse(raw || "{}"); }
        catch { throw new ApiError("Tarama verisi geçersiz."); }
        if (!body || Array.isArray(body) || typeof body !== "object") throw new ApiError("Tarama verisi geçersiz.");
        return json(autoStatus(await autoTick(env, body.scan)));
      }
      if (request.method === "POST" && path === "/api/testnet/device") {
        requireTestnetUser(request,env);
        const db = database(env);
        return json(await deviceMode(db,await autoLoad(db),await request.json()));
      }
      if (request.method === "POST" && path === "/api/testnet/auto/check") {
        requireTestnetUser(request, env);
        return json(await autoCheck(env, await autoLoad(database(env))));
      }
      if (path === "/api/testnet/auto") {
        requireTestnetUser(request, env);
        const db = database(env);
        const current = await autoLoad(db);
        if (request.method === "GET") return json(autoStatus(current));
        if (request.method === "POST") return json(autoStatus(await autoConfigure(request, env, db, current)));
      }
      if (request.method === "GET" && path === "/api/testnet/health") return json(await testnetHealth());
      if (request.method === "GET" && path === "/api/testnet/catalog") {
        const catalog = await testnetPublic("/api/v3/exchangeInfo", { permissions: "SPOT" });
        return json({ symbols: catalog.symbols.filter(item => item.quoteAsset === "USDT").map(item => ({
          symbol: item.symbol, quoteAsset: item.quoteAsset, status: item.status, orderTypes: item.orderTypes,
          isSpotTradingAllowed: item.isSpotTradingAllowed, quoteOrderQtyMarketAllowed: item.quoteOrderQtyMarketAllowed,
        })) });
      }
      if (request.method === "GET" && path === "/api/testnet") {
        requireTestnetUser(request, env);
        const current = await autoLoad(database(env));
        return json({ deviceMode:Boolean(current.deviceId), configured: Boolean(current.sealed) || testnetConfigured(env), saved: Boolean(current.sealed), environment: "Binance Spot Testnet" });
      }
      if (request.method === "POST" && path === "/api/testnet/session") return json(await testnetSession(request, env));
      if (request.method === "POST" && path === "/api/testnet/order") return json(await testnetOrder(request, env));
      return json({ error: "Sayfa bulunamadı." }, 404);
    } catch (error) {
      if(error instanceof SpotExchange.ExchangeError)error=upstream(error);
      if (!(error instanceof ApiError)) console.error(error instanceof Error ? error.name : "Unexpected error");
      return json({sourceStatus:error.sourceStatus,retryAt:error.retryAt, error: error instanceof ApiError ? error.message : "İstek şu anda tamamlanamadı." }, error.status || 502);
    }
  },
};
