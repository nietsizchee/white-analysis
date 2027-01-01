#!/usr/bin/env node
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  ANALYSIS_E3_HEALTH_VERSION,
  E3_SAFETY,
  buildE3HealthReport,
  createE3Backup,
  restoreE3Backup,
  verifyE3Backup,
} from "../server/analysis-e3-health.mjs";

const BOOLEAN_FLAGS = new Set([
  "--help",
  "--dry-run",
  "--execute",
  "--health",
  "--backup",
  "--restore",
  "--verify",
]);
const VALUE_FLAGS = new Set([
  "--checkpoint",
  "--forward",
  "--target",
  "--manifest",
  "--scope-experiment",
  "--scope-period",
  "--now",
  "--source-checkpoint",
  "--source-forward",
  "--expected-summary-hash",
]);
const FORBIDDEN_FLAGS = new Set([
  "--network",
  "--notify",
  "--notification",
  "--cron",
  "--deploy",
  "--trade",
  "--order",
  "--promote",
  "--signal",
]);

function usage() {
  process.stdout.write([
    "Kullanım:",
    "  node scripts/analysis-e3-restore.mjs",
    "  node scripts/analysis-e3-restore.mjs --health --checkpoint <d3.sqlite> --scope-experiment <id> --scope-period <period>",
    "  node scripts/analysis-e3-restore.mjs --backup --checkpoint <d3.sqlite> --forward <forward.sqlite> --target <yedek-dizini> --scope-experiment <id> --scope-period <period> [--execute]",
    "  node scripts/analysis-e3-restore.mjs --verify --manifest <manifest.json> [--scope-experiment <id> --scope-period <period>]",
    "  node scripts/analysis-e3-restore.mjs --restore --manifest <manifest.json> --target <yeni-dizin> [--source-checkpoint <asil.sqlite> --source-forward <asil-forward.sqlite>] [--execute]",
    "",
    "Varsayılan kip salt okunur/dry-run'dır. Yazma yalnız açık --execute ile ve ayrı hedefte yapılır.",
    "Ağ, bildirim, cron, gerçek emir veya canlı durdurma yoktur.",
  ].join("\n") + "\n");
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
  return { flags, values, errors };
}

function parseNow(value) {
  if (value === undefined) return undefined;
  if (/^-?\d+$/.test(value.trim())) {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : null;
  }
  const parsed = Date.parse(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function readScope(values) {
  const experimentId = values.get("--scope-experiment");
  const collectionPeriod = values.get("--scope-period");
  if (!experimentId && !collectionPeriod) return { scope: undefined, error: null };
  if (!experimentId || !collectionPeriod) return { scope: null, error: "scope_incomplete" };
  return { scope: { experimentId, collectionPeriod }, error: null };
}

function writeJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export async function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  if (parsed.errors.length) {
    process.stderr.write(`Geçersiz argüman: ${[...new Set(parsed.errors)].join(", ")}\n`);
    usage();
    return 2;
  }
  if (parsed.flags.has("--help")) {
    usage();
    return 0;
  }
  if (parsed.flags.has("--dry-run") && parsed.flags.has("--execute")) {
    process.stderr.write("--dry-run ve --execute birlikte kullanılamaz.\n");
    return 2;
  }
  const operations = ["--health", "--backup", "--restore", "--verify"].filter(flag => parsed.flags.has(flag));
  if (operations.length > 1) {
    process.stderr.write("Yalnız tek işlem seçilebilir.\n");
    return 2;
  }
  const operation = operations[0] ?? null;
  const execute = parsed.flags.has("--execute");
  const now = parseNow(parsed.values.get("--now"));
  if (parsed.values.has("--now") && now === null) {
    process.stderr.write("--now geçersiz.\n");
    return 2;
  }
  const scopeInfo = readScope(parsed.values);
  if (scopeInfo.error) {
    process.stderr.write("--scope-experiment ve --scope-period birlikte gerekir.\n");
    return 2;
  }
  if (operation === null) {
    writeJson({
      version: ANALYSIS_E3_HEALTH_VERSION,
      mode: "dry-run",
      operations: ["--health", "--backup", "--restore", "--verify"],
      defaultDryRun: true,
      executeRequiredForWrites: true,
      ...E3_SAFETY,
      engineId: "akelma-e3-health",
      message: "Varsayılan kip salt okunur/dry-run. İşlem seçilmedi; hiçbir dosya yazılmadı.",
    });
    return 0;
  }
  if (operation === "--health") {
    const checkpoint = parsed.values.get("--checkpoint");
    const result = await buildE3HealthReport({
      checkpointPath: checkpoint,
      scope: scopeInfo.scope,
      clock: now === undefined ? () => Date.now() : () => now,
      runtime: undefined,
      backupManifestPath: parsed.values.get("--manifest"),
    });
    writeJson(result);
    return result.status === "BLOCKED" ? 1 : 0;
  }
  if (operation === "--backup") {
    const checkpoint = parsed.values.get("--checkpoint");
    const forward = parsed.values.get("--forward");
    const target = parsed.values.get("--target");
    if (!checkpoint || !forward || !target) {
      process.stderr.write("--backup için --checkpoint, --forward ve --target gerekir.\n");
      return 2;
    }
    const result = await createE3Backup({
      checkpointPath: checkpoint,
      forwardPath: forward,
      targetDir: target,
      scope: scopeInfo.scope,
      dryRun: !execute,
      clock: now === undefined ? () => Date.now() : () => now,
    });
    writeJson(result);
    return result.status === "OK" ? 0 : 1;
  }
  if (operation === "--verify") {
    const manifest = parsed.values.get("--manifest");
    if (!manifest) {
      process.stderr.write("--verify için --manifest gerekir.\n");
      return 2;
    }
    const result = await verifyE3Backup({
      manifestPath: manifest,
      scope: scopeInfo.scope,
      expectedSummaryHash: parsed.values.get("--expected-summary-hash"),
    });
    writeJson(result);
    return result.status === "OK" ? 0 : result.status === "UNKNOWN" ? 1 : 1;
  }
  const manifest = parsed.values.get("--manifest");
  const target = parsed.values.get("--target");
  if (!manifest || !target) {
    process.stderr.write("--restore için --manifest ve --target gerekir.\n");
    return 2;
  }
  const result = await restoreE3Backup({
    manifestPath: manifest,
    targetDir: target,
    scope: scopeInfo.scope,
    dryRun: !execute,
    sourceCheckpointPath: parsed.values.get("--source-checkpoint"),
    sourceForwardPath: parsed.values.get("--source-forward"),
    expectedSummaryHash: parsed.values.get("--expected-summary-hash"),
    clock: now === undefined ? () => Date.now() : () => now,
  });
  writeJson(result);
  return result.status === "OK" ? 0 : 1;
}

const isDirectRun = Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectRun) {
  process.exitCode = await main();
}
