#!/usr/bin/env node
import fs from "node:fs";
import { reviewDecisions } from "../server/analysis-b4-review.mjs";

function usage() {
  return "Usage: node scripts/analysis-b4-report.mjs --input <dataset.json> [--protocol <protocol.json>]\n";
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function main(argv) {
  let input = null;
  let protocolFile = null;
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") {
      process.stdout.write(usage());
      return 0;
    }
    if (argument === "--input" || argument === "-i") {
      input = argv[++index] ?? null;
      continue;
    }
    if (argument === "--protocol" || argument === "-p") {
      protocolFile = argv[++index] ?? null;
      continue;
    }
    if (argument.startsWith("-")) throw new Error(`Bilinmeyen argüman: ${argument}\n${usage()}`);
    positional.push(argument);
  }
  input ??= positional[0] ?? null;
  protocolFile ??= positional[1] ?? null;
  if (!input) throw new Error(`Dataset JSON yolu gerekli.\n${usage()}`);
  const dataset = readJson(input);
  const protocol = protocolFile ? readJson(protocolFile) : isObject(dataset.protocol) ? dataset.protocol : {};
  const report = reviewDecisions(dataset, protocol);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  return 0;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
