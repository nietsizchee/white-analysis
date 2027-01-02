#!/usr/bin/env node
// AKELMA AWS isolated research runtime CLI.
// Default mode is an offline synthetic dry-run. No network, no orders,
// no live D1, no AWS connection, no paid service and no secret printing.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  AKELMA_AWS_RUNTIME_VERSION,
  createAwsResearchRuntime,
  runOfflineFixtureDryRun,
} from "../server/akelma-aws-runtime.mjs";
import { describeBackupPlan } from "../server/akelma-aws-backup.mjs";

const DEFAULT_FIXTURE = fileURLToPath(
  new URL("../tests/fixtures/akelma-aws-public-pages-synthetic.json", import.meta.url),
);

const BOOLEAN_FLAGS = new Set([
  "--help",
  "--dry-run",
  "--execute",
  "--offline-fixture",
  "--health",
  "--backup-plan",
]);
const VALUE_FLAGS = new Set(["--fixture", "--store", "--log-dir"]);
const FORBIDDEN_FLAGS = new Set([
  "--network",
  "--live",
  "--trade",
  "--order",
  "--testnet",
  "--deploy",
  "--promote",
  "--live-learning",
  "--aws",
  "--api-key",
  "--secret",
  "--d1",
  "--dark-analysis",
  "--force",
  "--delete",
]);

function usage() {
  return [
    `AKELMA AWS runtime ${AKELMA_AWS_RUNTIME_VERSION}`,
    "Kullanım:",
    "  node scripts/akelma-aws-runtime.mjs",
    "  node scripts/akelma-aws-runtime.mjs --dry-run [--fixture <sentetik.json>]",
    "  node scripts/akelma-aws-runtime.mjs --execute --offline-fixture --store <runtime.sqlite> [--fixture <sentetik.json>] [--log-dir <dizin>]",
    "  node scripts/akelma-aws-runtime.mjs --health --store <runtime.sqlite>",
    "  node scripts/akelma-aws-runtime.mjs --backup-plan",
    "",
    "Varsayılan kip dry-run ve ağsız sentetik fixture'dır; hiçbir dosya yazılmaz.",
    "--execute yalnız yerel SQLite'a sentetik fixture yazar; ağ, emir, D1, AWS veya özel veri yoktur.",
    "canTrade=false, canPromote=false, liveLearning=false, liveBackupStatus=BLOCKED, releaseStatus=BLOCKED.",
  ].join("\n") + "\n";
}

function parseArgs(args) {
  const flags = new Set();
  const values = new Map();
  const errors = [];
  for (let index = 0; index < args.length; index += 1) {
    const raw = args[index];
    if (FORBIDDEN_FLAGS.has(raw)) {
      errors.push("forbidden_flag");
      continue;
    }
    if (BOOLEAN_FLAGS.has(raw)) {
      flags.add(raw);
      continue;
    }
    if (VALUE_FLAGS.has(raw)) {
      const value = args[index + 1];
      if (typeof value !== "string" || !value.trim() || value.startsWith("--")) {
        errors.push(`missing_value:${raw}`);
      } else {
        values.set(raw, value);
        index += 1;
      }
      continue;
    }
    if (raw.startsWith("--") && raw.includes("=")) {
      const [flag, ...rest] = raw.split("=");
      const value = rest.join("=");
      if (FORBIDDEN_FLAGS.has(flag)) errors.push("forbidden_flag");
      else if (VALUE_FLAGS.has(flag) && value.trim()) values.set(flag, value);
      else errors.push("unknown_flag");
      continue;
    }
    errors.push(raw.startsWith("-") ? "unknown_flag" : "unexpected_argument");
  }
  return { flags, values, errors: [...new Set(errors)] };
}

function print(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function loadFixture(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

async function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  if (parsed.errors.length) {
    print({
      status: "BLOCKED",
      ok: false,
      issues: parsed.errors,
      canTrade: false,
      canPromote: false,
      liveLearning: false,
      liveBackupStatus: "BLOCKED",
      releaseStatus: "BLOCKED",
      extraCostUsd: 0,
    });
    process.exitCode = 2;
    return;
  }
  if (parsed.flags.has("--help")) {
    process.stdout.write(usage());
    return;
  }
  if (parsed.flags.has("--backup-plan")) {
    print(describeBackupPlan());
    return;
  }
  if (parsed.flags.has("--health")) {
    const storePath = parsed.values.get("--store");
    if (!storePath || !existsSync(storePath)) {
      print({
        status: "BLOCKED",
        ok: false,
        issues: ["store_missing"],
        liveBackupStatus: "BLOCKED",
        releaseStatus: "BLOCKED",
        canTrade: false,
        canPromote: false,
        liveLearning: false,
      });
      process.exitCode = 1;
      return;
    }
    const runtime = createAwsResearchRuntime({
      storePath,
      logDir: parsed.values.get("--log-dir"),
    });
    try {
      const report = runtime.healthReport();
      print(report);
      if (!report.ok) process.exitCode = 1;
    } finally {
      runtime.close();
    }
    return;
  }
  const fixturePath = parsed.values.get("--fixture") ?? DEFAULT_FIXTURE;
  const fixture = loadFixture(fixturePath);
  if (!fixture) {
    print({
      status: "BLOCKED",
      ok: false,
      issues: ["fixture_invalid"],
      networkUsed: false,
      canTrade: false,
      canPromote: false,
      liveLearning: false,
      liveBackupStatus: "BLOCKED",
      releaseStatus: "BLOCKED",
    });
    process.exitCode = 1;
    return;
  }
  if (!parsed.flags.has("--execute")) {
    const result = await runOfflineFixtureDryRun({ fixture });
    print(result);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  const storePath = parsed.values.get("--store");
  if (!storePath) {
    print({
      status: "BLOCKED",
      ok: false,
      issues: ["store_required_for_execute"],
      networkUsed: false,
      liveBackupStatus: "BLOCKED",
      releaseStatus: "BLOCKED",
    });
    process.exitCode = 2;
    return;
  }
  const runtime = createAwsResearchRuntime({
    storePath,
    logDir: parsed.values.get("--log-dir"),
  });
  try {
    const result = await runtime.runFixture({ fixture, execute: true });
    print(result);
    if (!result.ok) process.exitCode = 1;
  } finally {
    runtime.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}

export { main };
