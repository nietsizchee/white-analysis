// Worker-compatible D1 ingestion boundary that reuses the pure analysis
// adapter and the async D1 journal store. No Node built-ins or packages.

import { adaptScanForJournal } from "./analysis-journal-adapter.mjs";

function errorSummary(error) {
  return {
    name: error instanceof Error ? error.name : "Error",
    message: error instanceof Error ? error.message : String(error),
    code: typeof error?.code === "string" ? error.code : null,
  };
}

/**
 * Strict D1 adapter ingestion: adapts the verified collector/paper scan using
 * the existing pure adapter, then writes one atomic, idempotent scan batch.
 * Throws on invalid input or storage failure so jobs/tests can surface it.
 */
export async function ingestAnalysisScanD1(store, input = {}, options = {}) {
  if (!store || typeof store.recordScanCandidates !== "function") {
    throw new Error("Geçerli bir analiz D1 deposu gerekli.");
  }
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Analiz taraması girdisi nesne olmalı.");
  }
  const adapted = adaptScanForJournal(input);
  const sourceCodeVersion = options?.sourceCodeVersion ?? input.sourceCodeVersion;
  const collectionPeriod = options?.collectionPeriod ?? input.collectionPeriod;
  const stored = await store.recordScanCandidates({
    ...adapted,
    ...(sourceCodeVersion !== undefined ? { sourceCodeVersion } : {}),
    ...(collectionPeriod !== undefined ? { collectionPeriod } : {}),
    coverage: adapted.report.coverage,
    metrics: adapted.report.metricsBySymbol,
    report: adapted.report,
  });
  return {
    ok: true,
    ingested: true,
    adapted,
    stored,
    coverage: adapted.report.coverage,
    metrics: adapted.report.metricsBySymbol,
    executions: adapted.report.executions,
    error: null,
  };
}

/**
 * Failure-isolated boundary for the existing trading/scan flow. An analysis
 * journal failure is reported in the result and never thrown into callers.
 */
export async function ingestAnalysisScanD1Safely(store, input = {}, options = {}) {
  try {
    return await ingestAnalysisScanD1(store, input, options);
  } catch (error) {
    return {
      ok: false,
      ingested: false,
      adapted: null,
      stored: null,
      coverage: null,
      metrics: null,
      executions: null,
      error: errorSummary(error),
    };
  }
}

export default ingestAnalysisScanD1;
