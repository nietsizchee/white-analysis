const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const ROOT = join(__dirname, "..");
const FIXTURE = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/akelma-aws-public-pages-synthetic.json"), "utf8"));
const NOW = 1767225610000;
const GOOD_DISK = () => ({ ok: true, totalBytes: 20 * 1024 ** 3, freeBytes: 10 * 1024 ** 3, usedRatio: 0.5 });
const GOOD_MEMORY = () => 100 * 1024 ** 2;
const PASSPHRASE = "correct-horse-battery-staple-42";

const backupModule = require("../server/akelma-aws-backup.mjs");
const runtimeModule = require("../server/akelma-aws-runtime.mjs");
const storeModule = require("../server/akelma-aws-sqlite-store.mjs");

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), "akelma-aws-backup-test-"));
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true });
}

async function createRuntimeDb(dir) {
  const storePath = join(dir, "runtime.sqlite");
  const runtime = runtimeModule.createAwsResearchRuntime({
    storePath,
    clock: () => NOW,
    diskProbe: GOOD_DISK,
    memoryProbe: GOOD_MEMORY,
  });
  try {
    const run = await runtime.runFixture({ fixture: FIXTURE, execute: true });
    assert.equal(run.status, "OK");
    assert.equal(run.pageCount, 2);
  } finally {
    runtime.close();
  }
  return storePath;
}

test("backup plan requires private encrypted AWS-independent backup before real data", () => {
  const plan = backupModule.describeBackupPlan();
  assert.equal(plan.version, backupModule.AKELMA_AWS_BACKUP_PLAN_VERSION);
  assert.equal(plan.requiredBeforeStoringRealData, true);
  assert.equal(plan.encrypted, true);
  assert.equal(plan.standardCrypto, true);
  assert.equal(plan.cipher, "aes-256-gcm");
  assert.equal(plan.kdf.algorithm, "scrypt");
  assert.equal(plan.independentOfAwsAccount, true);
  assert.equal(plan.cloudProviderStored, false);
  assert.equal(plan.passphraseStoredInBackup, false);
  assert.equal(plan.privateDirectoryMode, "0700");
  assert.equal(plan.fileMode, "0600");
  assert.equal(plan.restoreTarget.mustBeNew, true);
  assert.equal(plan.restoreTarget.mustBeEmpty, true);
  assert.equal(plan.restoreTarget.overwriteExisting, false);
  assert.equal(plan.evidencePolicy.deleteOldBackupsAutomatically, false);
  assert.equal(plan.extraCostUsd, 0);
  assert.equal(plan.paidServicesRequired, false);
  assert.equal(plan.planUpgradeRequired, false);
  assert.equal(plan.liveBackupStatus, "BLOCKED");
  assert.equal(plan.releaseStatus, "BLOCKED");
  assert.ok(plan.checklist.some(item => item.includes("new empty local")));
  assert.ok(plan.checklist.some(item => item.includes("0700/0600")));
});

test("encrypted backup is private, verifiable and does not store the passphrase", async () => {
  const root = makeTempDir();
  try {
    const source = await createRuntimeDb(root);
    const target = join(root, "backup-1");
    const created = await backupModule.createEncryptedBackup({
      sourcePath: source,
      targetDir: target,
      passphrase: PASSPHRASE,
      now: NOW,
    });
    assert.equal(created.status, "OK");
    assert.equal(created.ok, true);
    assert.equal(created.passphraseStored, false);
    assert.equal(statSync(target).mode & 0o777, 0o700);
    for (const name of ["payload.enc", "manifest.json", "manifest.sha256"]) {
      const path = join(target, name);
      assert.ok(existsSync(path));
      assert.equal(statSync(path).mode & 0o777, 0o600);
    }
    const manifestText = readFileSync(join(target, "manifest.json"), "utf8");
    assert.ok(!manifestText.includes(PASSPHRASE));
    assert.ok(!manifestText.includes("synthetic-public-fixture"));
    assert.equal(created.manifest.cipher, "aes-256-gcm");
    assert.equal(created.manifest.kdf.algorithm, "scrypt");
    assert.equal(created.manifest.encrypted, true);
    assert.equal(created.manifest.independentOfAwsAccount, true);
    assert.equal(created.manifest.cloudProviderStored, false);
    assert.equal(created.manifest.passphraseStored, false);
    const ciphertext = readFileSync(join(target, "payload.enc"));
    assert.ok(!ciphertext.toString("latin1").includes("synthetic-public-fixture"));
    assert.equal(
      createHash("sha256").update(ciphertext).digest("hex"),
      created.manifest.ciphertext.sha256,
    );
    assert.equal(
      createHash("sha256").update(readFileSync(join(target, "manifest.json"))).digest("hex"),
      readFileSync(join(target, "manifest.sha256"), "utf8").trim(),
    );

    const verifiedWithoutPass = backupModule.verifyEncryptedBackup({ backupDir: target });
    assert.equal(verifiedWithoutPass.status, "OK");
    assert.equal(verifiedWithoutPass.ciphertextVerified, true);
    assert.equal(verifiedWithoutPass.decrypted, false);

    const verifiedWithPass = backupModule.verifyEncryptedBackupWithPassphrase({
      backupDir: target,
      passphrase: PASSPHRASE,
    });
    assert.equal(verifiedWithPass.status, "OK");
    assert.equal(verifiedWithPass.decrypted, true);
    assert.equal(verifiedWithPass.plaintextVerified, true);

    const wrongPass = backupModule.verifyEncryptedBackupWithPassphrase({
      backupDir: target,
      passphrase: "wrong-passphrase-12345",
    });
    assert.equal(wrongPass.status, "BLOCKED");
    assert.equal(wrongPass.code, "decryption_auth_failed");
    assert.equal(wrongPass.decrypted, false);

    const weak = await backupModule.createEncryptedBackup({
      sourcePath: source,
      targetDir: join(root, "backup-weak"),
      passphrase: "short",
      now: NOW,
    });
    assert.equal(weak.status, "BLOCKED");
    assert.equal(weak.code, "passphrase_invalid");

    const nonEmptyTarget = join(root, "non-empty");
    writeFileSync(nonEmptyTarget, "not a directory");
    const notDir = await backupModule.createEncryptedBackup({
      sourcePath: source,
      targetDir: nonEmptyTarget,
      passphrase: PASSPHRASE,
      now: NOW,
    });
    assert.equal(notDir.status, "BLOCKED");
    assert.equal(notDir.code, "target_not_directory");
  } finally {
    cleanup(root);
  }
});

test("tampered ciphertext is rejected before restore", async () => {
  const root = makeTempDir();
  try {
    const source = await createRuntimeDb(root);
    const target = join(root, "backup-tamper");
    const created = await backupModule.createEncryptedBackup({
      sourcePath: source,
      targetDir: target,
      passphrase: PASSPHRASE,
      now: NOW,
    });
    assert.equal(created.status, "OK");
    const payloadPath = join(target, "payload.enc");
    const bytes = Buffer.from(readFileSync(payloadPath));
    bytes[0] ^= 0xff;
    writeFileSync(payloadPath, bytes);
    const verified = backupModule.verifyEncryptedBackup({ backupDir: target });
    assert.equal(verified.status, "BLOCKED");
    assert.equal(verified.code, "ciphertext_hash_mismatch");
    const restoreTarget = join(root, "restore-tamper");
    const restored = backupModule.restoreEncryptedBackup({
      backupDir: target,
      targetDir: restoreTarget,
      passphrase: PASSPHRASE,
      now: NOW,
    });
    assert.equal(restored.status, "BLOCKED");
    assert.equal(existsSync(restoreTarget), false);
  } finally {
    cleanup(root);
  }
});

test("restore drill writes only to a new empty local target and verifies hash and SQLite integrity", async () => {
  const root = makeTempDir();
  try {
    const source = await createRuntimeDb(root);
    const backupDir = join(root, "backup-restore");
    const created = await backupModule.createEncryptedBackup({
      sourcePath: source,
      targetDir: backupDir,
      passphrase: PASSPHRASE,
      now: NOW,
    });
    assert.equal(created.status, "OK");
    const backupBefore = readFileSync(join(backupDir, "payload.enc"));
    const sourceBefore = readFileSync(source);

    const wrongTarget = join(root, "restore-wrong-pass");
    const wrong = backupModule.restoreEncryptedBackup({
      backupDir,
      targetDir: wrongTarget,
      passphrase: "wrong-passphrase-12345",
      now: NOW,
    });
    assert.equal(wrong.status, "BLOCKED");
    assert.equal(wrong.code, "decryption_auth_failed");
    assert.equal(existsSync(wrongTarget), false);

    const target = join(root, "restore-ok");
    const restored = backupModule.restoreEncryptedBackup({
      backupDir,
      targetDir: target,
      passphrase: PASSPHRASE,
      now: NOW,
    });
    assert.equal(restored.status, "OK");
    assert.equal(restored.ok, true);
    assert.equal(restored.integrity, "ok");
    assert.equal(restored.newEmptyTarget, true);
    assert.equal(restored.overwrittenExisting, false);
    assert.equal(restored.sourceBackupUnchanged, true);
    assert.equal(restored.actualCostUsd, 0);
    assert.equal(restored.canTrade, false);
    assert.equal(restored.canPromote, false);
    assert.equal(restored.liveLearning, false);
    assert.equal(restored.liveBackupStatus, "BLOCKED");
    assert.equal(restored.releaseStatus, "BLOCKED");
    assert.ok(existsSync(restored.restoredPath));
    assert.equal(statSync(target).mode & 0o777, 0o700);
    assert.equal(statSync(restored.restoredPath).mode & 0o777, 0o600);
    assert.equal(
      createHash("sha256").update(readFileSync(restored.restoredPath)).digest("hex"),
      restored.plaintextSha256,
    );
    assert.equal(restored.plaintextSha256, created.plaintextSha256);
    assert.equal(restored.ciphertextSha256, created.ciphertextSha256);

    const restoredStore = storeModule.createAwsResearchStore({ path: restored.restoredPath, clock: () => NOW });
    try {
      const chain = restoredStore.verifyChain();
      assert.equal(chain.ok, true);
      assert.equal(chain.pages, 2);
      assert.equal(chain.ledgerEntryCount, 26);
    } finally {
      restoredStore.close();
    }

    assert.deepEqual(readFileSync(join(backupDir, "payload.enc")), backupBefore);
    assert.deepEqual(readFileSync(source), sourceBefore);

    const nonEmpty = join(root, "restore-non-empty");
    writeFileSync(join(root, "existing.txt"), "evidence");
    const resultNonEmpty = backupModule.restoreEncryptedBackup({
      backupDir,
      targetDir: root,
      passphrase: PASSPHRASE,
      now: NOW,
    });
    assert.equal(resultNonEmpty.status, "BLOCKED");

    const insideBackup = join(backupDir, "nested");
    const resultNested = backupModule.restoreEncryptedBackup({
      backupDir,
      targetDir: insideBackup,
      passphrase: PASSPHRASE,
      now: NOW,
    });
    assert.equal(resultNested.status, "BLOCKED");
    assert.equal(resultNested.code, "restore_target_not_separate");

    const sameAsBackup = backupModule.restoreEncryptedBackup({
      backupDir,
      targetDir: backupDir,
      passphrase: PASSPHRASE,
      now: NOW,
    });
    assert.equal(sameAsBackup.status, "BLOCKED");

    const targetWithFile = join(root, "occupied");
    const occupied = join(root, "occupied-file");
    writeFileSync(occupied, "x");
    assert.equal(existsSync(nonEmpty), false);
    const restoreOccupiedParent = backupModule.restoreEncryptedBackup({
      backupDir,
      targetDir: targetWithFile,
      passphrase: PASSPHRASE,
      now: NOW,
    });
    assert.equal(restoreOccupiedParent.status, "OK");
    const secondRestore = backupModule.restoreEncryptedBackup({
      backupDir,
      targetDir: targetWithFile,
      passphrase: PASSPHRASE,
      now: NOW,
    });
    assert.equal(secondRestore.status, "BLOCKED");
    assert.equal(secondRestore.code, "target_not_empty");
    assert.ok(existsSync(occupied));
  } finally {
    cleanup(root);
  }
});
