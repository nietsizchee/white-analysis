// Files are confined to a brand-new, private, disposable fixture directory.
// No engine bindings, credential input, network, timer or caller-selected paths.
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createD2EvidenceBank, createFileAppendOnlyStore, sha256Hex } from "../../server/analysis-d2-bank.mjs";
import { createAnalysisD3Runtime } from "../../server/analysis-d3-runtime.mjs";
import { createSqliteD3ShadowStorage } from "../../server/analysis-d3-store.mjs";
import { createShadowCheckpointStore, runScheduledShadowCycle } from "../../server/analysis-b5-shadow-loop.mjs";
import { createE3Backup, verifyE3Backup, restoreE3Backup, buildE3HealthReport, renderE3HealthHtml }
  from "../../server/analysis-e3-health.mjs";
import { collectFixture, fixtureReceipt } from "./export-fixture.mjs";
import { checkForward, modelFixture } from "./forward-fixture.mjs";
import { scope } from "./worker.mjs";

async function checkpoint(path, data) {
  async function session(processId, exportReader) {
    const backend = createSqliteD3ShadowStorage({path});
    try {
      const store = createShadowCheckpointStore({backend});
      return await runScheduledShadowCycle({store, scope, exportReader, processId, owner:"fixture-owner",
        runId:"fixture-cycle", clock:()=>data.runAt});
    } finally { backend.close(); }
  }
  const result = await session("first",data.reader.read);
  if (!result.committed || result.canTrade !== false) throw Error("fenced_checkpoint");
  let repeatReads = 0;
  const again = await session("second",()=>{ repeatReads++; throw Error("duplicate_execution"); });
  if (repeatReads || !result.checkpointHash || again.checkpointHash !== result.checkpointHash || !again.committed) throw Error("checkpoint_replay");
  return {status:result.status, committed:result.committed, replay:true};
}

async function recovery(root, paths) {
  const targetDir = join(root,"backup"), manifestPath = join(targetDir,"manifest.json");
  const backup = await createE3Backup({...paths,targetDir,scope});
  if (backup.status !== "OK") throw Error("backup_" + (backup.issues ?? backup.code));
  const verify = await verifyE3Backup({manifestPath, scope});
  if (verify.status !== "OK") throw Error("backup_verification");
  const restoreOpts = {scope, manifestPath,sourceCheckpointPath:paths.checkpointPath, sourceForwardPath:paths.forwardPath};
  for (const suffix of ["first","second"]) {
    const restore = await restoreE3Backup({...restoreOpts,targetDir:join(root,suffix)});
    if (!restore.restored || restore.status !== "OK") throw Error("restore_failed");
  }
  const before = sha256Hex(readFileSync(paths.checkpointPath));
  const health = await buildE3HealthReport({scope,checkpointPath:paths.checkpointPath,backupManifestPath:manifestPath});
  if (health.sources?.readonly !== true || before !== sha256Hex(readFileSync(paths.checkpointPath)))
    throw Error("health_isolation");
  // Corrupt only the disposable backup after two clean restores.
  writeFileSync(manifestPath,"{}",{flag:"w"});
  const damaged = await restoreE3Backup({...restoreOpts,targetDir:join(root,"broken")});
  if (damaged.status !== "BLOCKED" || damaged.restored) throw Error("bad_backup_accepted");
  return {health, dr:{backup:backup.status,verify:verify.status,restores:2,corrupt:damaged.status}};
}

export async function previewShadow() {
  const root = mkdtempSync(join(tmpdir(),"akelma-fixture-"));
  try {
    const data = await collectFixture();
    const {receipt,trustedSources} = fixtureReceipt(data.bytes, data.runAt);
    const rawPath = join(root,"fixture.json");
    writeFileSync(rawPath,data.bytes,{flag:"wx",mode:0o600});
    const raw = readFileSync(rawPath,"utf8");
    if (sha256Hex(raw) !== data.rawHash) throw Error("raw_readback");
    const evidenceBank = createD2EvidenceBank({trustedSources,now:()=>data.runAt,
      store:createFileAppendOnlyStore(join(root,"receipts"))});
    const entry = await evidenceBank.ingest(raw,receipt);
    if (entry.status !== "ABSTAIN" || entry.code !== "synthetic_fixture_only" ||
        !entry.entry?.sourceSignatureVerified || entry.sourceProof) throw Error("fixture_trust");
    const paths = {checkpointPath:join(root,"checkpoint.sqlite"),forwardPath:join(root,"forward.sqlite")};
    const model = modelFixture();
    const runtime = createAnalysisD3Runtime({...paths,model,evidenceBank,clock:()=>data.runAt});
    let gate;
    try {
      gate = await runtime.run({...data.input, owner:"fixture-owner",processId:"fixture",runId:"denied",
        d1RawBytes:raw,receipt,b5Responses:data.input.responses});
      if (gate.status !== "ABSTAIN" || gate.d2Status !== "ABSTAIN" || gate.run?.committed)
        throw Error("synthetic_prospective_leak");
    } finally { await runtime.shutdown(); }
    // Independent offline checks. A refused D3 run cannot supply a prediction or score.
    const cycle = await checkpoint(paths.checkpointPath, data);
    const recorder = await checkForward(paths.forwardPath,model);
    const {health,dr} = await recovery(root,paths);
    const html = renderE3HealthHtml(health)
      .replace("<title>","<title>Çevrimdışı test · ")
      .replace("<h1>","<h1>Çevrimdışı test · ").replace("</h1>","</h1><p>Sentetik veri · Canlı bağlantı ve öğrenme kapalı · C7 UNKNOWN / ABSTAIN</p>");
    return {html, summary:{synthetic:true,pages:data.snapshots,reads:data.reads,sourceWrites:data.writes,
      exportSha256:data.rawHash,b4:data.audit,b5:data.trusted,c1:data.transfer,c1Issues:data.transferIssues,
      d2:entry.status,d3:gate.status,cycle,recorder,dr,health:health.status}};
  } finally { rmSync(root,{recursive:true,force:true}); }
}
