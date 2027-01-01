// There is deliberately no "enabled" configuration, network client or live runner.
import { pathToFileURL } from "node:url";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const safety = Object.freeze({enabled:false,liveLearning:false,scheduler:false,canTrade:false,
  canPromote:false, canChangePolicy:false, realC7Status:"UNKNOWN/ABSTAIN", production:"BLOCKED"});

export async function run(args = []) {
  if (!Array.isArray(args) || args.length !== 1 || args[0] !== "--fixture")
    return {summary:{...safety,status:Array.isArray(args) && !args.length ? "DISABLED" : "BLOCKED"}};
  const {researchFixture} = await import("./research.mjs");
  const {previewShadow} = await import("./shadow.mjs");
  const research = researchFixture();
  const {summary,html} = await previewShadow();
  return {html,summary:{...summary,research,...safety,status:"FIXTURE_ONLY"}};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const {summary,html} = await run(process.argv.slice(2));
    if (html) {
      const file = join(mkdtempSync(join(tmpdir(),"akelma-preview-")),"health.html");
      writeFileSync(file,html,{flag:"wx",mode:0o600});
      summary.preview = file;
    }
    if (summary.status === "BLOCKED") process.exitCode = 2;
    console.log(JSON.stringify(summary));
  } catch {
    console.error(JSON.stringify({...safety,status:"BLOCKED",reason:"fixture_check_failed"}));
    process.exitCode = 1;
  }
}
