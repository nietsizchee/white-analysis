import { mkdir, readFile, writeFile } from "node:fs/promises";

import { existsSync } from "node:fs";
const files = {
  "/exchange.js": ["text/javascript; charset=utf-8", "exchange.js"],
  "/futures-engine.js": ["text/javascript; charset=utf-8", "futures-engine.js"],
  "/futures-strategy.js": ["text/javascript; charset=utf-8", "futures-strategy.js"],
  "/futures.js": ["text/javascript; charset=utf-8", "futures.js"],
  "/": ["text/html; charset=utf-8", "index.html"],
  "/app.js": ["text/javascript; charset=utf-8", "app.js"],
  "/engine.js": ["text/javascript; charset=utf-8", "engine.js"],
  "/lab.js": ["text/javascript; charset=utf-8", "lab.js"],
  "/market.js": ["text/javascript; charset=utf-8", "market.js"],
  "/market.css": ["text/css; charset=utf-8", "market.css"],
  "/research.js": ["text/javascript; charset=utf-8", "research.js"],
  "/risk.js": ["text/javascript; charset=utf-8", "risk.js"],
  "/multi-replay.js": ["text/javascript; charset=utf-8", "multi-replay.js"],
  "/paper-auto.js": ["text/javascript; charset=utf-8", "paper-auto.js"],
  "/strategy-multi.js": ["text/javascript; charset=utf-8", "strategy-multi.js"],
  "/exit-study.json": ["application/json; charset=utf-8", "exit-study.json"],
  "/confirmation.json": ["application/json; charset=utf-8", "confirmation.json"],
  "/strategy-research.json": ["application/json; charset=utf-8", "strategy-research.json"],
  "/technical.js": ["text/javascript; charset=utf-8", "technical.js"],
};
for(const f of ["journal.js","journal-core.js","terminal.js","quant.js","filters.js","icons.js","vendor/lightweight-charts.js","terminal.css","spot-history.json","vendor/NOTICE.txt","vendor/LICENSE.txt"]){
  files["/"+f]=[(f.endsWith(".js")?"text/javascript":f.endsWith(".json")?"application/json":f.endsWith(".css")?"text/css":"text/plain")+"; charset=utf-8",f];
}
const assets = {};
for (const [route, [type, file]] of Object.entries(files)) {
  assets[route] = [type, await readFile("web/" + file, "utf8")];
}
assets["/index.html"] = assets["/"];
// Pinned collectors remain in the owner-only deployment.
if(existsSync(".openai/hosting.json")){
  for(const name of ["market-collector.py","paper-collector.py","multi-strategy-collector.py","terminal-collector.py"]){
    assets["/"+name]=["text/plain; charset=utf-8",await readFile("scripts/"+name,"utf8")];
  }
}
await mkdir("dist/server", { recursive: true });
const worker = (await readFile("server/control.mjs","utf8"))+"\n"+ await readFile("server/worker.mjs", "utf8");
const auto = await readFile("server/testnet-auto.mjs", "utf8");
// Build the same strategy, sizing, pending-order and settlement functions
// for both runtimes, excluding all server storage and credential handlers.
const core = [...auto.matchAll(/\/\/ shared-demo:start\n([\s\S]*?)\/\/ shared-demo:end/g)].map(m=>m[1]);
if(core.length!==5)throw new Error("Testnet ortak modül eksik");
const device = await readFile("server/device-client.mjs","utf8");
assets["/device.js"]=["text/javascript; charset=utf-8",device.replace("/* shared engine */",()=>core.join("\n"))];
const paper = await readFile("server/paper-auto.mjs", "utf8");
await writeFile("dist/server/index.js",
  assets["/journal-core.js"][1]+"\n"+assets["/quant.js"][1]+"\n"+assets["/filters.js"][1]+"\n"+assets["/exchange.js"][1] + "\n" + assets["/engine.js"][1] + "\n" + assets["/technical.js"][1] + "\nconst webAssets = " + JSON.stringify(assets) + ";\n" + assets["/risk.js"][1] + "\n" + auto + "\n" + assets["/strategy-multi.js"][1] + "\n" + paper + "\n" + worker);
