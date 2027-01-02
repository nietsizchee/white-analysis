// Offline contract inventory. Never import a runner, a Worker entry point or a collector.
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { pathToFileURL } from "node:url";

const server = new URL("../../server/",import.meta.url);
const worker = ["analysis-d1-readonly.mjs","analysis-b5-export-route.mjs","analysis-b2-export.mjs","analysis-data-contract.mjs"];
export async function inventory() {
  const rows = [];
  for (const name of readdirSync(server).filter(n=>/^analysis-[a-z0-9-]+\.mjs$/.test(n)).sort()) {
    const url = new URL(name,server);
    const src = readFileSync(url,"utf8");
    const mod = await import(url);
    const dependencies = [...new Set(Array.from(src.matchAll(/(?:^import\s+|\bfrom\s+|\bimport\(\s*)["']([^"']+)["']/gm),
      m=>m[1].startsWith(".") ? posix.normalize("server/"+m[1]) : m[1]))].sort();
    const versions = Object.fromEntries(Object.entries(mod).filter(([key,v])=>typeof v === "string" &&
      (key.includes("VERSION") || key === "FIXTURE_CHAIN")));
    if (mod.E1_DEMO_CONTRACT) versions.contract = mod.E1_DEMO_CONTRACT.version;
    rows.push({path:"server/"+name,versions,sha256:createHash("sha256").update(src).digest("hex"),
      entrypoints:Object.keys(mod).filter(k=>typeof mod[k]==="function" && k!=="default"),
      dependencies,workerGraph:worker.includes(name)});
  }
  const byName = new Map(rows.map(r=>[r.path,r]));
  function builtins(row,seen = new Set()) {
    if (!row || seen.has(row.path)) return [];
    seen.add(row.path);
    return row.dependencies.flatMap(d=>d.startsWith("node:") ? [d] : builtins(byName.get(d),seen));
  }
  for (const row of rows) {
    row.nodeBuiltins = [...new Set(builtins(row))].sort();
    if (row.workerGraph && row.nodeBuiltins.length) throw Error("node_dependency_in_worker");
  }
  return rows;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await inventory(),null,2));
