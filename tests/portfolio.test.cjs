"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const engine = require("../web/engine.js");
const technical = require("../web/technical.js");
const risk = require("../web/risk.js");
const replay = require("../web/multi-replay.js");
const hour = technical.hour;
const end = Date.UTC(2026, 11, 31, 21);
const rows = Array.from({ length: 105 }, (_, i) => {
  const t = end + (i - 105) * hour;
  return [t, 100, 101, 99, 100, 500, t + hour - 1, 50000, 0, 0, 0, 0];
});

test("UTC timestamps and Istanbul midnight rollover", () => {
  const app = fs.readFileSync("web/app.js", "utf8");
  const format = vm.runInNewContext(app.slice(app.indexOf("const fullDate"), app.indexOf("const sides")) + "csvTimestamp");
  assert.equal(format(end), "2027-01-01T00:00:00.000+03:00");
  assert.equal(Date.parse(format(end - 1)), end - 1);
  const bars = engine.marketCandles(rows, end);
  assert.equal(engine.simulate(bars).state.history.at(-1).time, end);
});

test("unfinished candle cannot change a signal", () => {
  const current = [end, 10, 10000, 1, 9000, 1e8, end + hour - 1, 1e8, 0, 0, 0, 0];
  assert.deepEqual(technical.evaluate([...rows, current], end), technical.evaluate(rows, end));
  assert.equal(engine.closedRows([...rows, current], end).length, 105);
});

test("reject gaps, duplicates, malformed bars, stale data and future candles", () => {
  const invalid = rows.map(row => [...row]);
  invalid[40][2] = 1;
  for (const sample of [rows.filter((_,i) => i !== 7), [rows[0], ...rows], invalid,
    rows.slice(0,-1), [...rows, [end + hour, ...rows[0].slice(1)]]]) {
    assert.throws(() => engine.closedRows(sample, end));
    assert.equal(technical.evaluate(sample, end), null);
  }
});

test("paper portfolio catches up once after a gap", () => {
  const bars = engine.marketCandles(rows, end);
  const first = engine.simulate(bars.slice(0, 85)).state;
  const resumed = engine.simulate(bars, first).state;
  assert.equal(resumed.history.length, 21);
  assert.deepEqual(engine.simulate(bars, resumed).state, resumed);
  assert.throws(() => engine.simulate(bars.slice(70), first));
});

test("no overspending and no sixth or correlated position", () => {
  const signal = { price: 100, atr: 1 };
  const changes = Array.from({ length: 48 }, (_,i) => Math.sin(i));
  assert.equal(risk.budget(signal, 4.99, [], changes), 0);
  assert.equal(risk.budget(signal, NaN, [], changes), 0);
  assert.equal(risk.budget(signal, 5000, [], changes), 20);
  const position = { basis:100, amount:.2, atr:1, changes };
  assert.equal(risk.budget(signal, 80, [position], changes), 0);
  assert.equal(risk.budget(signal, 80, Array(5).fill(position), changes), 0);
  assert.equal(risk.budget(signal, 80, [{...position, atr:10, changes:changes.map(x=>-x)}], changes), 0);
});

test("daily lock survives recovery until Turkish midnight", () => {
  const session = risk.session(null, end - 3 * hour, 100);
  const lock = risk.session(session, end - hour, 97);
  assert(risk.session(lock, end - 1, 101).locked);
  assert(!risk.session(lock, end, 95).locked);
});

function harness() {
  const ctx = { PortfolioRisk: risk, Technical: technical, ApiError: Error, Date, database: env => env.DB };
  vm.runInNewContext(fs.readFileSync("server/testnet-auto.mjs", "utf8"), ctx);
  return ctx;
}

test("multiple holdings are valued against the 100 USDT allocation", () => {
  const positions = { BTCUSDT:{amount:.2,basis:100}, ETHUSDT:{amount:1,basis:12} };
  const data = harness().valuation({positions, ledger:{realized:2}}, {BTCUSDT:110,ETHUSDT:14});
  assert.equal(data.positions.length, 2);
  assert.equal(data.cash, 70);
  assert.equal(data.equity, 106);
  assert.equal(data.unrealized, 4);
  assert.equal(harness().valuation({positions,ledger:{realized:0}},{}).equity,null);
});

test("checked candle, incomplete scan and pending order never resubmit", async () => {
  const ctx = harness();
  const latest = Math.floor(Date.now()/hour)*hour-hour;
  const state = { enabled:true, checked:latest, positions:{} };
  ctx.autoLoad = async () => state;
  ctx.loadCloud = async () => ({state:{last:latest}});
  ctx.testnetCall = async () => assert.fail("unexpected exchange access");
  assert.equal(await ctx.runScan({}, {}), state);
  state.checked -= hour;
  await assert.rejects(ctx.runScan({}, {capturedAt:Date.now(), universe:2, eligible:2,
    markets:[], breadth:.5, complete:false}), /Eksik/);
  state.pending = {started:Date.now()};
  assert.equal(await ctx.runScan({}, {}), state);
});

test("a lost order response reconciles by saved id using GET only", async () => {
  const ctx = harness();
  const pending = {side:"BUY",symbol:"ETHUSDT",id:"saved"};
  const current = {pending, positions:{}, ledger:{buys:0,fees:{}}, recentOrders:[]};
  ctx.testnetCall = async (_,method,path,params) => {
    assert.equal(method,"GET");
    assert.equal(params.origClientOrderId,"saved");
    throw Error("offline");
  };
  await assert.rejects(ctx.autoSettle(null,current,{}),/offline/);
  assert.equal(current.pending.id,"saved");
});

test("stale scans blocked before any call and overlapping writes fail closed", async () => {
  const ctx = harness();
  assert.throws(() => ctx.evaluateAuto({capturedAt:end-480001},end),/güncel/);
  const db = {prepare:()=>({bind:()=>({run:async()=>({meta:{changes:0}})})})};
  await assert.rejects(ctx.autoSave(db,{revision:3},{pending:{}}),/değişti/);
});

test("research uses only preceding closes and separates held out sessions", () => {
  const bars = Array.from({length:720},(_,i)=>{
    const t = end + (i - 720) * hour;
    return [t,...rows[0].slice(1,6),t+hour-1,...rows[0].slice(7)];
  });
  const checked = {evaluate(window,time){
    assert.equal(window.at(-1)[6],time-1);
    return technical.evaluate(window,time);
  }};
  const [first,second] = replay.run({BTCUSDT:bars,ETHUSDT:bars},end,checked).periods;
  assert.equal(first.lastClose+hour,second.firstClose);
  assert.equal(second.lastClose,end);
  assert.equal(second.equity,100);
});

test("Binance permits one-character and non-Latin codes without weakening bar checks", () => {
  const ctx = harness();
  const markets = ["BTCUSDT", "AUSDT", "币安人生USDT"].map(symbol => ({symbol, bid:100, ask:100.1, volume:1e7, rows}));
  const scan = {capturedAt:end, universe:3, eligible:3, markets, breadth:.5, complete:true};
  const result = ctx.evaluateAuto(scan,end);
  assert.equal(result.evaluated.size,3);
  assert.equal(result.stats.invalid,0);
  markets[1] = {...markets[1], symbol:"A/USDT"};
  assert.equal(ctx.evaluateAuto(scan,end).stats.invalid,1);
  markets[1] = {...markets[1], symbol:"AUSDT", rows:rows.slice(1)};
  assert.equal(ctx.evaluateAuto(scan,end).stats.invalid,1);
});

test("explicit Testnet key renewal works while enabled and preserves ledger", async () => {
  const ctx = harness();
  const original = { enabled:true, positions:{}, dust:{}, pending:null, sealed:{old:true}, ledger:{buys:2}, checked:123 };
  const credentials = {key:"fixture",secret:"fixture"};
  const request = {json:async()=>({rotate:true,credentials})};
  ctx.testnetCredentials = value => value;
  ctx.testnetCall = async (_, method, path) => {
    assert.equal(method,"GET");
    assert.equal(path,"/api/v3/account");
    return {canTrade:true};
  };
  ctx.autoSeal = async () => ({new:true});
  ctx.autoSave = async (_,state,change) => ({...state,...change});
  const result = await ctx.autoConfigure(request,{},null,original);
  assert.equal(result.sealed.new,true);
  assert.equal(result.ledger,original.ledger);
  assert.equal(result.checked,123);
  assert.equal(result.enabled,true);
  await assert.rejects(ctx.autoConfigure(request,{},null,{...original,pending:{}}),/bekleyen emir/);
  await assert.rejects(ctx.autoConfigure(request,{},null,{...original,positions:{BTCUSDT:{amount:1}}}),/pozisyon/);
  ctx.testnetCall = async () => {throw Error("-2015")};
  ctx.autoSave = async () => assert.fail("failed key verification must not write");
  await assert.rejects(ctx.autoConfigure(request,{},null,original),/-2015/);
});

test("read-only Testnet health reports market and account independently without orders", async () => {
  const ctx = harness();
  ctx.testnetPublic = async path => {
    assert.equal(path,"/api/v3/exchangeInfo");
    throw Error("HTTP 451");
  };
  ctx.autoUnseal = async () => ({});
  ctx.testnetCall = async (_, method, path) => {
    assert.equal(method,"GET");
    assert.equal(path,"/api/v3/account");
    return {canTrade:true,balances:[]};
  };
  ctx.autoSave = async () => assert.fail("read-only connection check");
  const result = await ctx.autoCheck({}, {sealed:{}});
  assert.equal(result.market.ok,false);
  assert.equal(result.account.ok,true);
  assert.match(result.market.reason,/451/);
});

test("verified key is encrypted once, restored without browser credentials, retained on stop", async () => {
  const ctx = harness();
  ctx.crypto = require("node:crypto").webcrypto;
  ctx.TextEncoder = TextEncoder; ctx.TextDecoder = TextDecoder; ctx.atob = atob; ctx.btoa = btoa;
  const env = {WHITE_TESTNET_VAULT_KEY:Buffer.alloc(32,7).toString("base64")};
  const access = {BINANCE_TESTNET_KEY:"test-key-fixture",BINANCE_TESTNET_SECRET:"test-secret-fixture"};
  const initial = {enabled:true,positions:{},dust:{},pending:null,ledger:{buys:3},checked:123};
  ctx.testnetCredentials = () => access;
  let writes=0, checks=0;
  ctx.testnetCall = async (received,method,path) => {
    assert.equal(received.BINANCE_TESTNET_KEY,access.BINANCE_TESTNET_KEY);
    assert.equal(method,"GET"); assert.equal(path,"/api/v3/account");
    checks++; return {canTrade:true,balances:[]};
  };
  ctx.autoSave = async (_,state,change) => {writes++;return {...state,...change}};
  const stored = await ctx.saveTestnetConnection(env,null,initial,{});
  assert.equal(stored.ledger,initial.ledger);
  assert.equal(stored.enabled,true);
  assert(!JSON.stringify(stored.sealed).includes(access.BINANCE_TESTNET_SECRET));
  assert.equal((await ctx.savedTestnetAccess(env,stored)).BINANCE_TESTNET_SECRET,access.BINANCE_TESTNET_SECRET);
  await ctx.verifyTestnetAccount(await ctx.savedTestnetAccess(env,stored));
  assert.equal(writes,1); assert.equal(checks,2);
  const stopped = await ctx.autoConfigure({json:async()=>({enabled:false})},env,null,stored);
  assert.equal(stopped.enabled,false); assert.equal(stopped.sealed,stored.sealed);
  await ctx.saveTestnetConnection(env,null,stopped,{});
  assert.equal(writes,2);
  ctx.testnetCredentials = () => ({BINANCE_TESTNET_KEY:"other",BINANCE_TESTNET_SECRET:"other"});
  await assert.rejects(ctx.saveTestnetConnection(env,null,{...stored,pending:{}},{}),/bekleyen emir/);
  ctx.testnetCall = async()=>{throw Error("HTTP 451")};
  await assert.rejects(ctx.saveTestnetConnection(env,null,stopped,{}),/451/);
  assert.equal(writes,2);
  const removed = await ctx.forgetTestnetConnection(null,stopped);
  assert.equal(removed.sealed,null); assert.equal(removed.ledger,initial.ledger);
});
