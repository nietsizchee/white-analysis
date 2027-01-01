#!/usr/bin/env node
// Local package importer only. This command deliberately has no network client.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  createD2EvidenceBank,
  createFileAppendOnlyStore,
} from "../server/analysis-d2-bank.mjs";

function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!["--package", "--registry", "--store"].includes(key) || parsed[key]) {
      throw new Error("Usage: analysis-d2-import.mjs --package FILE --registry FILE --store DIR");
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${key}`);
    parsed[key] = value;
    index += 1;
  }
  if (!parsed["--package"] || !parsed["--registry"] || !parsed["--store"]) {
    throw new Error("Usage: analysis-d2-import.mjs --package FILE --registry FILE --store DIR");
  }
  return parsed;
}

async function readJson(path, label) {
  const bytes = await readFile(path);
  if (bytes.length > 25 * 1024 * 1024) throw new Error(`${label} exceeds 25 MiB`);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return JSON.parse(text);
}

export async function runD2Import(argv, output = console, dependencies = {}) {
  const args = parseArgs(argv);
  const [packageFile, registry] = await Promise.all([
    readJson(args["--package"], "Package"),
    readJson(args["--registry"], "Source registry"),
  ]);
  if (typeof packageFile.rawBytes !== "string" || !packageFile.receipt) {
    throw new Error("Package must contain rawBytes (UTF-8 text) and receipt");
  }
  const bank = createD2EvidenceBank({
    store: createFileAppendOnlyStore(args["--store"]),
    trustedSources: registry,
    now: dependencies.now,
  });
  const result = await bank.ingest(packageFile.rawBytes, packageFile.receipt);
  output.log(JSON.stringify({
    status: result.status,
    code: result.code ?? null,
    evidenceClass: packageFile.receipt.kind ?? null,
    recordCount: result.recordCount ?? null,
    rootHash: result.rootHash ?? null,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
  }));
  if (result.status === "BLOCKED") process.exitCode = 1;
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runD2Import(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "D2 local import failed");
    process.exitCode = 1;
  }
}
