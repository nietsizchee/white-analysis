#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { buildAnalysisB1Report } from "../server/analysis-b1-report.mjs";

function usage() {
  return [
    "Kullanım: node scripts/analysis-b1-report.mjs <girdi.json> [--now <UTC-ms|ISO>] [--target-rule strict_after|core_at_or_after]",
    "Girdi analysis_scans, analysis_candidates, analysis_followups ve isteğe bağlı journal/candles içerir.",
    "Varsayılan hedef kuralı core_at_or_after; strict_after yalnızca --target-rule strict_after ile seçilir.",
    "Rapor yalnızca stdout'a yazılır; ağ, D1 veya işlem yazması yapmaz.",
  ].join("\n");
}

function parseArgs(argv) {
  let input = null;
  let now;
  let targetRule;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") return { help: true };
    if (argument === "--now") {
      now = argv[++index];
      if (!now) throw new Error("--now için UTC milisaniye veya ISO timestamp gerekli.");
      continue;
    }
    if (argument.startsWith("--now=")) {
      now = argument.slice("--now=".length);
      continue;
    }
    if (argument === "--target-rule") {
      targetRule = argv[++index];
      if (!targetRule) throw new Error("--target-rule için strict_after veya core_at_or_after gerekli.");
      continue;
    }
    if (argument.startsWith("--target-rule=")) {
      targetRule = argument.slice("--target-rule=".length);
      continue;
    }
    if (argument.startsWith("-")) throw new Error(`Bilinmeyen argüman: ${argument}`);
    if (input !== null) throw new Error("Yalnızca bir girdi JSON dosyası verin.");
    input = argument;
  }
  if (!input) throw new Error("Girdi JSON dosyası gerekli.");
  return { input, now, targetRule };
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }
  const source = args.input === "-" ? readFileSync(0, "utf8") : readFileSync(args.input, "utf8");
  const input = JSON.parse(source);
  const report = buildAnalysisB1Report(input, { now: args.now, targetRule: args.targetRule });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`analysis-b1-report: ${error.message}\n`);
    process.exitCode = 1;
  }
}
