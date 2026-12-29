#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { runAnalysisB5Integration } from "../server/analysis-b5-integration.mjs";

function usage() {
  return [
    "Kullanım: node scripts/analysis-b5-integration.mjs --input <bundle.json> [--protocol <protocol.json>]",
    "Girdi offline B2 export paketi, evidence ve protocol JSON'udur; ağ, D1, cron veya yazma işlemi yapmaz.",
    "Rapor yalnızca stdout'a JSON olarak yazılır; canTrade ve canChangePolicy her zaman false'dur.",
  ].join("\n");
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function parseArgs(argv) {
  let input = null;
  let protocol = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") return { help: true };
    if (argument === "--input" || argument === "-i") {
      input = argv[++index] ?? null;
      if (!input) throw new Error("--input için JSON dosya yolu gerekli.");
      continue;
    }
    if (argument.startsWith("--input=")) {
      input = argument.slice("--input=".length);
      continue;
    }
    if (argument === "--protocol" || argument === "-p") {
      protocol = argv[++index] ?? null;
      if (!protocol) throw new Error("--protocol için JSON dosya yolu gerekli.");
      continue;
    }
    if (argument.startsWith("--protocol=")) {
      protocol = argument.slice("--protocol=".length);
      continue;
    }
    if (argument.startsWith("-") && argument !== "-") throw new Error(`Bilinmeyen argüman: ${argument}`);
    if (input !== null) throw new Error("Yalnızca bir girdi JSON dosyası verin.");
    input = argument;
  }
  if (!input) throw new Error("Girdi JSON dosyası gerekli.");
  return { input, protocol };
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }
  const bundle = args.input === "-" ? JSON.parse(readFileSync(0, "utf8")) : readJson(args.input);
  if (args.protocol) {
    const protocol = readJson(args.protocol);
    bundle.protocol = { ...(bundle.protocol ?? {}), ...protocol };
  }
  const report = runAnalysisB5Integration(bundle);
  process.stdout.write(`${JSON.stringify(report)}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`analysis-b5-integration: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
