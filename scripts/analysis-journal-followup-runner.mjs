#!/usr/bin/env node
// Standalone one-shot analysis follow-up runner. DISABLED BY DEFAULT
// (enabled: false); no scheduler is installed. Uses only local SQLite and
// public unauthenticated Binance Spot kline GET data.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runFollowupOnce } from "../server/analysis-journal-followup-runner.mjs";

function parseCliArgs(argv) {
  const idx = argv.indexOf("--config");
  if (idx === -1) return {};
  if (!argv[idx + 1]) throw new Error("--config için dosya yolu gerekli.");
  const filePath = path.resolve(argv[idx + 1]);
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  Promise.resolve()
    .then(() => runFollowupOnce(parseCliArgs(process.argv.slice(2))))
    .then(result => {
      process.stdout.write(`${JSON.stringify({
        status: result.status,
        enabled: result.enabled,
        reason: result.reason ?? null,
        experimentId: result.experimentId ?? null,
        counts: result.report?.counts ?? null,
        processing: result.report?.processing ?? null,
        grossHypotheticalOnly: true,
        netPortfolioProfit: false,
        disclaimer: result.report?.disclaimer ?? null,
      }, null, 2)}\n`);
    })
    .catch(error => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
