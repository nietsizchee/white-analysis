#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { evaluateD6Validation } from "../server/analysis-d6-validation.mjs";

function usage() {
  process.stdout.write("Kullanım: node scripts/analysis-d6-evaluate.mjs --dry-run --input <yerel-json>\n");
}

async function main(args) {
  if (args.includes("--help")) {
    usage();
    return 0;
  }
  const inputIndex = args.indexOf("--input");
  if (!args.includes("--dry-run") || inputIndex < 0 || !args[inputIndex + 1]) {
    usage();
    process.stderr.write("Yalnız --dry-run ile yerel dosya değerlendirmesi desteklenir.\n");
    return 2;
  }
  let input;
  try {
    input = JSON.parse(await readFile(resolve(args[inputIndex + 1]), "utf8"));
  } catch (error) {
    process.stderr.write(`Girdi okunamadı: ${error.message}\n`);
    return 2;
  }
  const result = evaluateD6Validation(input);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result.status === "FIXTURE_ONLY" ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
