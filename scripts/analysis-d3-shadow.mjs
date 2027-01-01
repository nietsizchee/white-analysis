import { runSyntheticD3DryRun } from "../server/analysis-d3-runtime.mjs";

const args = new Set(process.argv.slice(2));
const hasOnlySafeFlags = [...args].every(flag => ["--dry-run", "--synthetic"].includes(flag));

if (args.size === 0) {
  process.stdout.write(`${JSON.stringify({
    status: "ABSTAIN",
    schedulerEnabled: false,
    canTrade: false,
    canPromote: false,
    issues: ["scheduler_disabled"],
  })}\n`);
} else if (!hasOnlySafeFlags || !args.has("--dry-run") || !args.has("--synthetic")) {
  process.stderr.write("Yalnız --dry-run --synthetic kipine izin verilir.\n");
  process.exitCode = 2;
} else {
  try {
    const result = runSyntheticD3DryRun({
      synthetic: true,
      network: false,
      canTrade: false,
      canPromote: false,
      records: [],
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`D3 sentetik doğrulama başarısız: ${error.message}\n`);
    process.exitCode = 1;
  }
}
