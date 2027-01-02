#!/usr/bin/env node
// AKELMA AWS runtime backup CLI: dry-run plan by default, encrypted private
// local backup, verification and restore drill to a new empty local target.
// No AWS connection, no S3, no paid service, no extra cost.

import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  describeBackupPlan,
  createEncryptedBackup,
  verifyEncryptedBackup,
  verifyEncryptedBackupWithPassphrase,
  restoreEncryptedBackup,
} from "../server/akelma-aws-backup.mjs";

const BOOLEAN_FLAGS = new Set(["--help", "--plan", "--create", "--verify", "--restore"]);
const VALUE_FLAGS = new Set(["--source", "--backup", "--target", "--passphrase-file", "--passphrase-env", "--restored-name"]);
const FORBIDDEN_FLAGS = new Set([
  "--network", "--aws", "--s3", "--deploy", "--trade", "--order", "--testnet",
  "--promote", "--live", "--live-learning", "--passphrase", "--secret", "--api-key",
]);

function usage() {
  return [
    "AKELMA AWS şifreli yerel yedek CLI",
    "Kullanım:",
    "  node scripts/akelma-aws-backup.mjs",
    "  node scripts/akelma-aws-backup.mjs --plan",
    "  node scripts/akelma-aws-backup.mjs --create --source <runtime.sqlite> --target <yeni-dizin> [--passphrase-env AKELMA_BACKUP_PASSPHRASE | --passphrase-file <özel-dosya>]",
    "  node scripts/akelma-aws-backup.mjs --verify --backup <yedek-dizini> [--passphrase-env ... | --passphrase-file ...]",
    "  node scripts/akelma-aws-backup.mjs --restore --backup <yedek-dizini> --target <yeni-boş-dizin> [--passphrase-env ... | --passphrase-file ...]",
    "",
    "Varsayılan kip yalnız plan yazdırır. AWS hesabına bağlanmaz; ek ücret 0 USD.",
    "Parola komut satırı argümanı olarak verilmez; yalnız ortam değişkeni veya özel dosyadan okunur.",
    "liveBackupStatus=BLOCKED, RELEASE=BLOCKED.",
  ].join("\n") + "\n";
}

function parseArgs(args) {
  const flags = new Set();
  const values = new Map();
  const errors = [];
  for (let index = 0; index < args.length; index += 1) {
    const raw = args[index];
    if (FORBIDDEN_FLAGS.has(raw)) { errors.push("forbidden_flag"); continue; }
    if (BOOLEAN_FLAGS.has(raw)) { flags.add(raw); continue; }
    if (VALUE_FLAGS.has(raw)) {
      const value = args[index + 1];
      if (typeof value !== "string" || !value.trim() || value.startsWith("--")) errors.push(`missing_value:${raw}`);
      else { values.set(raw, value); index += 1; }
      continue;
    }
    errors.push(raw.startsWith("-") ? "unknown_flag" : "unexpected_argument");
  }
  return { flags, values, errors: [...new Set(errors)] };
}

function readPassphrase(values) {
  const envName = values.get("--passphrase-env");
  if (envName) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(envName)) return { error: "passphrase_env_invalid" };
    const value = process.env[envName];
    if (!value) return { error: "passphrase_env_missing" };
    return { passphrase: value };
  }
  const file = values.get("--passphrase-file");
  if (file) {
    try {
      const path = resolve(file);
      const mode = statSync(path).mode & 0o777;
      if ((mode & 0o077) !== 0) return { error: "passphrase_file_permissions_too_open" };
      const value = readFileSync(path, "utf8").replace(/\r?\n$/, "");
      if (!value) return { error: "passphrase_file_empty" };
      return { passphrase: value };
    } catch {
      return { error: "passphrase_file_unreadable" };
    }
  }
  return { passphrase: undefined };
}

function print(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  if (parsed.errors.length) {
    print({ status: "BLOCKED", ok: false, issues: parsed.errors, extraCostUsd: 0, liveBackupStatus: "BLOCKED", releaseStatus: "BLOCKED" });
    process.exitCode = 2;
    return;
  }
  if (parsed.flags.has("--help")) { process.stdout.write(usage()); return; }
  if (parsed.flags.has("--create")) {
    const sourcePath = parsed.values.get("--source");
    const targetDir = parsed.values.get("--target");
    if (!sourcePath || !targetDir) {
      print({ status: "BLOCKED", ok: false, issues: ["source_and_target_required"], extraCostUsd: 0 });
      process.exitCode = 2;
      return;
    }
    const pass = readPassphrase(parsed.values);
    if (pass.error || !pass.passphrase) {
      print({ status: "BLOCKED", ok: false, issues: [pass.error ?? "passphrase_required"], extraCostUsd: 0 });
      process.exitCode = 2;
      return;
    }
    const result = await createEncryptedBackup({ sourcePath, targetDir, passphrase: pass.passphrase });
    print(result);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (parsed.flags.has("--verify")) {
    const backupDir = parsed.values.get("--backup");
    if (!backupDir) {
      print({ status: "BLOCKED", ok: false, issues: ["backup_required"], extraCostUsd: 0 });
      process.exitCode = 2;
      return;
    }
    const pass = readPassphrase(parsed.values);
    if (pass.error) {
      print({ status: "BLOCKED", ok: false, issues: [pass.error], extraCostUsd: 0 });
      process.exitCode = 2;
      return;
    }
    const result = pass.passphrase
      ? verifyEncryptedBackupWithPassphrase({ backupDir, passphrase: pass.passphrase })
      : verifyEncryptedBackup({ backupDir });
    print(result);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (parsed.flags.has("--restore")) {
    const backupDir = parsed.values.get("--backup");
    const targetDir = parsed.values.get("--target");
    if (!backupDir || !targetDir) {
      print({ status: "BLOCKED", ok: false, issues: ["backup_and_target_required"], extraCostUsd: 0 });
      process.exitCode = 2;
      return;
    }
    const pass = readPassphrase(parsed.values);
    if (pass.error || !pass.passphrase) {
      print({ status: "BLOCKED", ok: false, issues: [pass.error ?? "passphrase_required"], extraCostUsd: 0 });
      process.exitCode = 2;
      return;
    }
    const result = restoreEncryptedBackup({
      backupDir,
      targetDir,
      passphrase: pass.passphrase,
      restoredFileName: parsed.values.get("--restored-name"),
    });
    print(result);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  print(describeBackupPlan());
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}

export { main };
