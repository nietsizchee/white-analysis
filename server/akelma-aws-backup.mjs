// AKELMA AWS runtime — private, encrypted, AWS-account-independent backup.
//
// Standard cryptography only: scrypt (KDF) + AES-256-GCM. The passphrase is
// supplied by the operator, is never written to the backup or manifest, and
// the backup target is a local private directory independent of AWS. A restore
// must go to a new empty local target and is verified by hash and SQLite
// integrity check.

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";

export const AKELMA_AWS_BACKUP_VERSION = "akelma-aws-backup-v1";
export const AKELMA_AWS_BACKUP_MANIFEST_VERSION = "akelma-aws-backup-manifest-v1";
export const AKELMA_AWS_BACKUP_PLAN_VERSION = "akelma-aws-backup-plan-v1";
export const AKELMA_AWS_BACKUP_CIPHER = "aes-256-gcm";
export const AKELMA_AWS_BACKUP_KDF = Object.freeze({
  algorithm: "scrypt",
  N: 16384,
  r: 8,
  p: 1,
  keyLen: 32,
  maxmem: 64 * 1024 * 1024,
});
export const AKELMA_AWS_BACKUP_FILE_NAME = "payload.enc";
export const AKELMA_AWS_BACKUP_MANIFEST_NAME = "manifest.json";
export const AKELMA_AWS_BACKUP_CHECKSUM_NAME = "manifest.sha256";
export const AKELMA_AWS_RESTORED_FILE_NAME = "restored-runtime.sqlite";

const HASH_PATTERN = /^[0-9a-f]{64}$/;
const SAFE_RESTORE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.sqlite$/;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fail(code) {
  return Object.assign(new Error(code), { code });
}

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function safeInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function sha256Buffer(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function validHash(value) {
  return typeof value === "string" && HASH_PATTERN.test(value);
}

function deepFreeze(value) {
  if ((isObject(value) || Array.isArray(value)) && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function blocked(code, extra = {}) {
  return deepFreeze({ status: "BLOCKED", ok: false, code, issues: [code], ...extra });
}

function pathIsInside(parent, child) {
  const parentResolved = resolve(parent);
  const childResolved = resolve(child);
  return childResolved === parentResolved || childResolved.startsWith(parentResolved + sep);
}

function readPrivateDirectory(targetDir) {
  if (existsSync(targetDir)) {
    if (!statSync(targetDir).isDirectory()) throw fail("target_not_directory");
    if (readdirSync(targetDir).length > 0) throw fail("target_not_empty");
    chmodSync(targetDir, 0o700);
  } else {
    mkdirSync(targetDir, { recursive: true, mode: 0o700 });
    chmodSync(targetDir, 0o700);
  }
}

function modeOf(path) {
  try { return statSync(path).mode & 0o777; } catch { return null; }
}

function modeIsPrivate(mode) {
  return mode !== null && (mode & 0o077) === 0;
}

function validatePassphrase(passphrase) {
  if (typeof passphrase !== "string" || passphrase.length < 12 || passphrase.length > 1024) {
    throw fail("passphrase_invalid");
  }
}

function manifestText(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function describeBackupPlan() {
  return deepFreeze({
    version: AKELMA_AWS_BACKUP_PLAN_VERSION,
    backupVersion: AKELMA_AWS_BACKUP_VERSION,
    requiredBeforeStoringRealData: true,
    encrypted: true,
    standardCrypto: true,
    cipher: AKELMA_AWS_BACKUP_CIPHER,
    kdf: AKELMA_AWS_BACKUP_KDF,
    independentOfAwsAccount: true,
    cloudProviderStored: false,
    privateDirectoryMode: "0700",
    fileMode: "0600",
    passphraseStoredInBackup: false,
    passphraseSource: "operator-supplied offline secret (environment or private file, never committed)",
    hashVerification: Object.freeze({
      manifestSha256: true,
      ciphertextSha256: true,
      plaintextSha256: true,
      sqliteIntegrityCheckOnRestore: true,
    }),
    restoreTarget: Object.freeze({
      mustBeNew: true,
      mustBeEmpty: true,
      mustBeLocal: true,
      mustNotEqualOrContainBackup: true,
      overwriteExisting: false,
    }),
    evidencePolicy: Object.freeze({
      deleteOldBackupsAutomatically: false,
      deleteLogsAutomatically: false,
      deleteSourceOnBackup: false,
      failedRestoreRemovesOnlyItsOwnPartialOutput: true,
    }),
    liveBackupStatus: "BLOCKED",
    releaseStatus: "BLOCKED",
    extraCostUsd: 0,
    paidServicesRequired: false,
    planUpgradeRequired: false,
    darkAnalysis: false,
    canTrade: false,
    canPromote: false,
    liveLearning: false,
    checklist: Object.freeze([
      "Choose a private local target outside the AWS account and outside the repository.",
      "Set a strong operator passphrase outside the backup directory; never commit it.",
      "Create the encrypted backup with createEncryptedBackup() or the CLI --create.",
      "Verify manifest.sha256, ciphertext SHA-256 and permissions (0700/0600).",
      "Restore to a new empty local directory with restoreEncryptedBackup().",
      "Verify the restored database SHA-256 and SQLite integrity before any real data collection.",
      "Record the restore drill result in the operator log; keep old evidence and backups.",
      "Keep liveBackupStatus=BLOCKED and RELEASE=BLOCKED until a real approved drill passes.",
    ]),
  });
}

async function snapshotSqlitePrivate(sourcePath, tempPath) {
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    const integrity = source.prepare("PRAGMA integrity_check").all();
    if (integrity.length !== 1 || Object.values(integrity[0] ?? {})[0] !== "ok") {
      throw fail("source_integrity_failed");
    }
    await sqliteBackup(source, tempPath);
    chmodSync(tempPath, 0o600);
  } finally {
    try { source.close(); } catch {}
  }
}

export async function createEncryptedBackup(options = {}) {
  const opts = isObject(options) ? options : {};
  const sourcePath = text(opts.sourcePath) ? resolve(text(opts.sourcePath)) : null;
  const targetDir = text(opts.targetDir) ? resolve(text(opts.targetDir)) : null;
  const passphrase = opts.passphrase;
  const now = safeInteger(opts.now) ?? Date.now();
  if (!sourcePath || !existsSync(sourcePath) || !statSync(sourcePath).isFile()) {
    return blocked("source_missing");
  }
  if (!targetDir) return blocked("target_required");
  if (resolve(targetDir) === resolve(dirname(sourcePath))) return blocked("target_not_separate");
  try {
    validatePassphrase(passphrase);
  } catch (error) {
    return blocked(error.code);
  }
  let tempPath = null;
  const createdFiles = [];
  try {
    if (existsSync(targetDir)) {
      if (!statSync(targetDir).isDirectory()) return blocked("target_not_directory");
      if (readdirSync(targetDir).length > 0) return blocked("target_not_empty");
    }
    readPrivateDirectory(targetDir);
    tempPath = join(targetDir, `.snapshot-${randomBytes(8).toString("hex")}.tmp`);
    await snapshotSqlitePrivate(sourcePath, tempPath);
    const plaintext = readFileSync(tempPath);
    chmodSync(tempPath, 0o600);
    const plaintextSha256 = sha256Buffer(plaintext);
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const key = scryptSync(passphrase, salt, AKELMA_AWS_BACKUP_KDF.keyLen, {
      N: AKELMA_AWS_BACKUP_KDF.N,
      r: AKELMA_AWS_BACKUP_KDF.r,
      p: AKELMA_AWS_BACKUP_KDF.p,
      maxmem: AKELMA_AWS_BACKUP_KDF.maxmem,
    });
    const cipher = createCipheriv(AKELMA_AWS_BACKUP_CIPHER, key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const payloadPath = join(targetDir, AKELMA_AWS_BACKUP_FILE_NAME);
    writeFileSync(payloadPath, ciphertext, { flag: "wx", mode: 0o600 });
    createdFiles.push(payloadPath);
    chmodSync(payloadPath, 0o600);
    const manifest = {
      version: AKELMA_AWS_BACKUP_MANIFEST_VERSION,
      format: "encrypted-sqlite-single-file",
      createdAt: now,
      cipher: AKELMA_AWS_BACKUP_CIPHER,
      kdf: {
        algorithm: AKELMA_AWS_BACKUP_KDF.algorithm,
        N: AKELMA_AWS_BACKUP_KDF.N,
        r: AKELMA_AWS_BACKUP_KDF.r,
        p: AKELMA_AWS_BACKUP_KDF.p,
        keyLen: AKELMA_AWS_BACKUP_KDF.keyLen,
        saltHex: salt.toString("hex"),
      },
      ivHex: iv.toString("hex"),
      authTagHex: authTag.toString("hex"),
      plaintext: { bytes: plaintext.length, sha256: plaintextSha256 },
      ciphertext: {
        name: AKELMA_AWS_BACKUP_FILE_NAME,
        bytes: ciphertext.length,
        sha256: sha256Buffer(ciphertext),
      },
      source: { kind: "akelma-aws-sqlite", integrity: "ok" },
      encrypted: true,
      independentOfAwsAccount: true,
      cloudProviderStored: false,
      privateDirectoryMode: "0700",
      fileMode: "0600",
      passphraseStored: false,
    };
    const manifestSerialized = manifestText(manifest);
    const manifestSha256 = sha256Buffer(Buffer.from(manifestSerialized, "utf8"));
    const manifestPath = join(targetDir, AKELMA_AWS_BACKUP_MANIFEST_NAME);
    const checksumPath = join(targetDir, AKELMA_AWS_BACKUP_CHECKSUM_NAME);
    writeFileSync(manifestPath, manifestSerialized, { flag: "wx", mode: 0o600 });
    createdFiles.push(manifestPath);
    chmodSync(manifestPath, 0o600);
    writeFileSync(checksumPath, `${manifestSha256}\n`, { flag: "wx", mode: 0o600 });
    createdFiles.push(checksumPath);
    chmodSync(checksumPath, 0o600);
    rmSync(tempPath, { force: true });
    tempPath = null;
    return deepFreeze({
      status: "OK",
      ok: true,
      backupDir: targetDir,
      manifestPath,
      checksumPath,
      manifest,
      manifestSha256,
      ciphertextSha256: manifest.ciphertext.sha256,
      plaintextSha256,
      passphraseStored: false,
    });
  } catch (error) {
    if (tempPath) { try { rmSync(tempPath, { force: true }); } catch {} }
    for (const path of createdFiles) { try { rmSync(path, { force: true }); } catch {} }
    return blocked(error?.code ?? "backup_failed");
  }
}

export function verifyEncryptedBackup(options = {}) {
  const opts = isObject(options) ? options : {};
  const backupDir = text(opts.backupDir) ? resolve(text(opts.backupDir)) : null;
  if (!backupDir) return blocked("backup_dir_required");
  const issues = [];
  const manifestPath = join(backupDir, AKELMA_AWS_BACKUP_MANIFEST_NAME);
  const checksumPath = join(backupDir, AKELMA_AWS_BACKUP_CHECKSUM_NAME);
  const payloadPath = join(backupDir, AKELMA_AWS_BACKUP_FILE_NAME);
  if (!existsSync(backupDir) || !statSync(backupDir).isDirectory()) {
    return blocked("backup_dir_missing", { backupDir });
  }
  if (!modeIsPrivate(modeOf(backupDir))) issues.push("backup_dir_permissions_too_open");
  if (!existsSync(manifestPath)) issues.push("manifest_missing");
  if (!existsSync(checksumPath)) issues.push("manifest_checksum_missing");
  if (!existsSync(payloadPath)) issues.push("payload_missing");
  if (issues.length) {
    return deepFreeze({
      status: "BLOCKED",
      ok: false,
      code: issues[0],
      issues: [...new Set(issues)],
      backupDir,
    });
  }
  let manifestRaw;
  let manifest;
  let checksumText;
  let manifestSha256;
  try {
    const manifestBytes = readFileSync(manifestPath);
    manifestRaw = manifestBytes.toString("utf8");
    manifestSha256 = sha256Buffer(manifestBytes);
    checksumText = readFileSync(checksumPath, "utf8").trim();
    manifest = JSON.parse(manifestRaw);
  } catch {
    return blocked("manifest_invalid", { backupDir });
  }
  if (!validHash(checksumText) || checksumText !== manifestSha256) {
    issues.push("manifest_checksum_mismatch");
  }
  if (!isObject(manifest) || manifest.version !== AKELMA_AWS_BACKUP_MANIFEST_VERSION ||
      manifest.format !== "encrypted-sqlite-single-file" ||
      manifest.cipher !== AKELMA_AWS_BACKUP_CIPHER ||
      manifest.encrypted !== true ||
      manifest.independentOfAwsAccount !== true ||
      manifest.cloudProviderStored !== false ||
      manifest.passphraseStored !== false) {
    issues.push("manifest_invalid");
  }
  if (isObject(manifest)) {
    const kdf = manifest.kdf;
    if (!isObject(kdf) || kdf.algorithm !== "scrypt" ||
        kdf.N !== AKELMA_AWS_BACKUP_KDF.N || kdf.r !== AKELMA_AWS_BACKUP_KDF.r ||
        kdf.p !== AKELMA_AWS_BACKUP_KDF.p || kdf.keyLen !== AKELMA_AWS_BACKUP_KDF.keyLen ||
        typeof kdf.saltHex !== "string" || !/^[0-9a-f]{32}$/.test(kdf.saltHex)) {
      issues.push("kdf_invalid");
    }
    if (typeof manifest.ivHex !== "string" || !/^[0-9a-f]{24}$/.test(manifest.ivHex)) {
      issues.push("iv_invalid");
    }
    if (typeof manifest.authTagHex !== "string" || !/^[0-9a-f]{32}$/.test(manifest.authTagHex)) {
      issues.push("auth_tag_invalid");
    }
    if (!isObject(manifest.plaintext) || !validHash(manifest.plaintext.sha256) ||
        safeInteger(manifest.plaintext.bytes) === null || manifest.plaintext.bytes < 0) {
      issues.push("plaintext_metadata_invalid");
    }
    if (!isObject(manifest.ciphertext) || manifest.ciphertext.name !== AKELMA_AWS_BACKUP_FILE_NAME ||
        !validHash(manifest.ciphertext.sha256) ||
        safeInteger(manifest.ciphertext.bytes) === null || manifest.ciphertext.bytes < 0) {
      issues.push("ciphertext_metadata_invalid");
    }
  }
  let ciphertextVerified = false;
  if (issues.length === 0) {
    const ciphertext = readFileSync(payloadPath);
    if (ciphertext.length !== manifest.ciphertext.bytes) issues.push("ciphertext_size_mismatch");
    if (sha256Buffer(ciphertext) !== manifest.ciphertext.sha256) issues.push("ciphertext_hash_mismatch");
    for (const path of [payloadPath, manifestPath, checksumPath]) {
      if (!modeIsPrivate(modeOf(path))) issues.push("backup_file_permissions_too_open");
    }
    ciphertextVerified = issues.length === 0;
  }
  const safeIssues = [...new Set(issues)].sort();
  const ok = safeIssues.length === 0;
  return deepFreeze({
    status: ok ? "OK" : "BLOCKED",
    ok,
    code: ok ? null : safeIssues[0],
    issues: safeIssues,
    backupDir,
    manifestPath,
    manifestSha256,
    createdAt: isObject(manifest) ? safeInteger(manifest.createdAt) : null,
    manifest: isObject(manifest) ? manifest : null,
    ciphertextVerified,
    decrypted: false,
    verifiedAt: safeInteger(opts.now) ?? Date.now(),
  });
}

function decryptVerifiedPayload(backupDir, manifest, passphrase) {
  validatePassphrase(passphrase);
  const kdf = manifest.kdf;
  const salt = Buffer.from(kdf.saltHex, "hex");
  const iv = Buffer.from(manifest.ivHex, "hex");
  const authTag = Buffer.from(manifest.authTagHex, "hex");
  const ciphertext = readFileSync(join(backupDir, manifest.ciphertext.name));
  const key = scryptSync(passphrase, salt, kdf.keyLen, {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    maxmem: AKELMA_AWS_BACKUP_KDF.maxmem,
  });
  let plaintext;
  try {
    const decipher = createDecipheriv(manifest.cipher, key, iv);
    decipher.setAuthTag(authTag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw fail("decryption_auth_failed");
  }
  if (plaintext.length !== manifest.plaintext.bytes) throw fail("plaintext_size_mismatch");
  if (sha256Buffer(plaintext) !== manifest.plaintext.sha256) throw fail("plaintext_hash_mismatch");
  return plaintext;
}

export function verifyEncryptedBackupWithPassphrase(options = {}) {
  const verification = verifyEncryptedBackup(options);
  if (!verification.ok) return verification;
  try {
    decryptVerifiedPayload(resolve(options.backupDir), verification.manifest, options.passphrase);
    return deepFreeze({ ...verification, decrypted: true, plaintextVerified: true });
  } catch (error) {
    return deepFreeze({
      ...verification,
      status: "BLOCKED",
      ok: false,
      code: error?.code ?? "decryption_failed",
      issues: [error?.code ?? "decryption_failed"],
      decrypted: false,
      plaintextVerified: false,
    });
  }
}

export function restoreEncryptedBackup(options = {}) {
  const opts = isObject(options) ? options : {};
  const backupDir = text(opts.backupDir) ? resolve(text(opts.backupDir)) : null;
  const targetDir = text(opts.targetDir) ? resolve(text(opts.targetDir)) : null;
  const restoredName = text(opts.restoredFileName) ?? AKELMA_AWS_RESTORED_FILE_NAME;
  const now = safeInteger(opts.now) ?? Date.now();
  if (!backupDir) return blocked("backup_dir_required");
  if (!targetDir) return blocked("target_required");
  if (!SAFE_RESTORE_NAME.test(restoredName)) return blocked("restore_file_name_invalid");
  const verification = verifyEncryptedBackup({ backupDir });
  if (!verification.ok) {
    return blocked(verification.issues[0] ?? "backup_verification_failed", {
      issues: verification.issues,
    });
  }
  if (pathIsInside(backupDir, targetDir) || pathIsInside(targetDir, backupDir)) {
    return blocked("restore_target_not_separate");
  }
  if (existsSync(targetDir)) {
    if (!statSync(targetDir).isDirectory()) return blocked("target_not_directory");
    if (readdirSync(targetDir).length > 0) return blocked("target_not_empty");
  }
  const restoredPath = join(targetDir, restoredName);
  if (existsSync(restoredPath)) return blocked("restore_target_exists");
  let plaintext;
  try {
    plaintext = decryptVerifiedPayload(backupDir, verification.manifest, opts.passphrase);
  } catch (error) {
    return blocked(error?.code ?? "decryption_failed");
  }
  const directoryExisted = existsSync(targetDir);
  try {
    readPrivateDirectory(targetDir);
    if (existsSync(restoredPath)) return blocked("restore_target_exists");
    writeFileSync(restoredPath, plaintext, { flag: "wx", mode: 0o600 });
    chmodSync(restoredPath, 0o600);
    const restoredSha256 = sha256Buffer(readFileSync(restoredPath));
    if (restoredSha256 !== verification.manifest.plaintext.sha256) {
      throw fail("restored_hash_mismatch");
    }
    const db = new DatabaseSync(restoredPath, { readOnly: true });
    try {
      const rows = db.prepare("PRAGMA integrity_check").all();
      if (rows.length !== 1 || Object.values(rows[0] ?? {})[0] !== "ok") {
        throw fail("restored_integrity_failed");
      }
    } finally {
      try { db.close(); } catch {}
    }
    return deepFreeze({
      status: "OK",
      ok: true,
      backupDir,
      targetDir,
      restoredPath,
      restoredFileName: restoredName,
      plaintextSha256: restoredSha256,
      ciphertextSha256: verification.manifest.ciphertext.sha256,
      manifestSha256: verification.manifestSha256,
      restoredBytes: plaintext.length,
      integrity: "ok",
      sourceBackupUnchanged: true,
      newEmptyTarget: true,
      overwrittenExisting: false,
      restoredAt: now,
      actualCostUsd: 0,
      canTrade: false,
      canPromote: false,
      liveLearning: false,
      liveBackupStatus: "BLOCKED",
      releaseStatus: "BLOCKED",
    });
  } catch (error) {
    try { if (existsSync(restoredPath)) rmSync(restoredPath, { force: true }); } catch {}
    if (!directoryExisted) {
      try {
        if (existsSync(targetDir) && readdirSync(targetDir).length === 0) rmSync(targetDir, { recursive: true, force: true });
      } catch {}
    }
    return blocked(error?.code ?? "restore_failed", { backupDir, targetDir });
  }
}
