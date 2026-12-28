#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { buildAnalysisB3Report, METRIC_DEFINITIONS } from "../server/analysis-b3-indicators.mjs";

function usage() {
  return [
    "Kullanım: node scripts/analysis-b3-indicators.mjs <b2-merge-json> [--now <UTC-ms|ISO>] [--ranges]",
    "Girdi B2 mergeAnalysisB2ExportPages çıktısıdır; ağ, D1 veya yazma işlemi yapmaz.",
    "--ranges metrik aralıklarını ve sınır kurallarını JSON olarak basar.",
  ].join("\n");
}

function parseArgs(argv) {
  let input = null;
  let now;
  let ranges = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") return { help: true };
    if (argument === "--ranges") {
      ranges = true;
      continue;
    }
    if (argument === "--now") {
      now = argv[++index];
      if (!now) throw new Error("--now için UTC milisaniye veya ISO timestamp gerekli.");
      continue;
    }
    if (argument.startsWith("--now=")) {
      now = argument.slice("--now=".length);
      continue;
    }
    if (argument.startsWith("-") && argument !== "-") throw new Error(`Bilinmeyen argüman: ${argument}`);
    if (input !== null) throw new Error("Yalnızca bir girdi JSON dosyası verin.");
    input = argument;
  }
  if (!ranges && !input) throw new Error("Girdi JSON dosyası gerekli.");
  return { input, now, ranges };
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }
  if (args.ranges) {
    process.stdout.write(`${JSON.stringify(METRIC_DEFINITIONS, null, 2)}\n`);
    return 0;
  }
  const source = args.input === "-" ? readFileSync(0, "utf8") : readFileSync(args.input, "utf8");
  const input = JSON.parse(source);
  const report = buildAnalysisB3Report(input, { now: args.now });
  process.stdout.write(`${JSON.stringify(report)}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`analysis-b3-indicators: ${error.message}\n`);
    process.exitCode = 1;
  }
}
