// Build the complete five-file ESM graph in a new directory. Link it with
// Web APIs only, without Node, wrangler credentials or a network transport.
import { SourceTextModule, createContext } from "node:vm";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const source = fileURLToPath(new URL("../../",import.meta.url));
const root = mkdtempSync(join(tmpdir(),"akelma-worker-"));
const files = ["integration/akelma/worker.mjs","server/analysis-d1-readonly.mjs",
  "server/analysis-b5-export-route.mjs","server/analysis-b2-export.mjs",
  "server/analysis-data-contract.mjs"];
const context = createContext({Response,Request,URL,URLSearchParams,Headers,TextEncoder,TextDecoder,
  crypto, structuredClone, btoa, atob}, {codeGeneration:{strings:false,wasm:false}});
const graph = new Map(), digest = createHash("sha256");
try {
  for (const file of files) {
    const bytes = readFileSync(join(source,file));
    mkdirSync(dirname(join(root,file)),{recursive:true});
    writeFileSync(join(root,file),bytes);
    digest.update(file).update(bytes);
  }
  function load(file) {
    if (!files.includes(file)) throw Error("dependency_outside_worker_graph");
    if (!graph.has(file)) graph.set(file,new SourceTextModule(readFileSync(join(root,file),"utf8"),
      {context,identifier:file}));
    return graph.get(file);
  }
  const entry = load(files[0]);
  await entry.link((specifier,parent)=>{
    assert.ok(specifier.startsWith("."));
    return load(relative(root,resolve(root,dirname(parent.identifier),specifier)));
  });
  await entry.evaluate();
  assert.equal(graph.size,5);
  const app = entry.namespace.default;
  assert.equal((await app.fetch(new Request("https://fixture.invalid/analysis"),{enabled:true})).status,404);
  assert.deepEqual(Object.keys(app),["fetch"]);
  console.log(JSON.stringify({modules:graph.size,sha256:digest.digest("hex"),scheduled:false,defaultStatus:404}));
} finally { rmSync(root,{recursive:true,force:true}); }
