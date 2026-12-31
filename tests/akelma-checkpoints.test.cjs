// A00 compatibility audit for B5.5c + C1.2a checkpoints.
// Offline only: synthetic fixtures, temporary in-memory D1, no network, no
// real orders, no production writes. The tests do not weaken existing guards.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { pathToFileURL } = require("node:url");
const { createFakeD1 } = require("./fixtures/fake-d1.cjs");
const Quant = require("../web/quant.js");
const MultiStrategy = require("../web/strategy-multi.js");

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;
const SCAN = Date.UTC(2026, 0, 15, 10, 0, 0);
const DECISION = SCAN + 2 * 60_000; // 10:02 UTC, separate from scanTime 10:00
const TARGET_TIME = DECISION + 4 * HOUR; // 14:02 UTC
const TARGET_OPEN = Date.UTC(2026, 0, 15, 14, 0, 0);
const TARGET_CLOSE = Date.UTC(2026, 0, 15, 14, 5, 0);
const ACCESS_AT = TARGET_CLOSE + 1000;
const CUTOFF = SCAN + 26 * HOUR;
const EXP = "exp-akelma-a00";
const PERIOD = "period-akelma-a00";
const SCORE_DEF = "score-v1";
const HASH_POLICY = "c".repeat(64);
const SYMBOLS = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"];
const SCOPE = { experimentId: EXP, collectionPeriod: PERIOD, scoreDefinitionId: SCORE_DEF };
const BOUNDARIES = {
  trainStartAt: SCAN - 30 * HOUR,
  validationStartAt: SCAN + 100 * HOUR,
  testStartAt: SCAN + 110 * HOUR,
  holdoutStartAt: SCAN + 200 * HOUR,
  holdoutEndAt: SCAN + 300 * HOUR,
};
const TABLE_COLUMNS = {
  analysis_scans: ["scan_key", "experiment_id", "scan_time", "quoted_at", "decision_time", "source_code_version", "collection_period", "coverage_json", "metrics_json", "report_json"],
  analysis_candidates: ["candidate_id", "experiment_id", "scan_time", "symbol", "strategy", "decision", "reject_reason", "score", "entry_price", "fee_rate", "slippage_rate", "volume_24h", "btc_15m_change_pct", "eth_15m_change_pct", "rvol_5m", "rvol_15m", "ema21_distance_pct", "ema21_reference_json", "vwap_distance_pct", "vwap_reference_json", "market_breadth", "data_time", "decision_time", "missing_data_json", "journal_snapshot_json", "source_code_version", "collection_period"],
  analysis_followups: ["followup_id", "candidate_id", "experiment_id", "scan_time", "decision_time", "symbol", "strategy", "horizon_hours", "target_time", "target_candle_open_time", "target_candle_close_time", "entry_price", "status", "close_price", "candle_open_time", "candle_close_time", "observed_at", "return_pct", "missing_reason", "source_code_version", "collection_period"],
};

let modulePromise;
async function modules() {
  if (!modulePromise) {
    modulePromise = Promise.all([
      import(pathToFileURL(path.resolve("server/analysis-b5-export-route.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b2-export.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b4-audit.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b1-report.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b3-indicators.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b4-labels.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b5-trusted-reader.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-c1-information.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-c1-registry.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-c1-label-transfer.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-c1-predictive-contribution.mjs")).href),
    ]).then(([route, b2, audit, b1, b3, labels, trusted, info, registry, transfer, predictive]) => ({
      route, b2, audit, b1, b3, labels, trusted, info, registry, transfer, predictive,
    }));
  }
  return modulePromise;
}

function sha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function approx(left, right, tolerance = 1e-7) {
  return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}
function targetFor(decisionTime, horizonHours) {
  const targetTime = decisionTime + horizonHours * HOUR;
  const close = Math.ceil(targetTime / FIVE_MIN) * FIVE_MIN;
  return { targetTime, open: close - FIVE_MIN, close };
}

function makeAkelmaDataset() {
  const scans = [];
  const candidates = [];
  const followups = [];
  const featureEvents = [];
  const access = [];
  scans.push({
    scan_key: `${EXP}:${SCAN}`,
    experiment_id: EXP,
    scan_time: SCAN,
    quoted_at: SCAN + 1000,
    decision_time: DECISION,
    source_code_version: "akelma-a00-fixture",
    collection_period: PERIOD,
    coverage_json: JSON.stringify({ complete: true, gaps: [] }),
    metrics_json: null,
    report_json: null,
  });
  for (let index = 0; index < SYMBOLS.length; index += 1) {
    const symbol = SYMBOLS[index];
    const candidateId = `c-0-${symbol}`;
    const closePrice = index % 2 === 0 ? 102 : 99;
    const score = 65 + ((index * 7) % 31);
    const regime = index % 3;
    const breadth = regime === 0 ? 0.6 : regime === 1 ? 0.4 : 0.5;
    candidates.push({
      candidate_id: candidateId,
      experiment_id: EXP,
      scan_time: SCAN,
      symbol,
      strategy: "champion",
      decision: "accepted",
      reject_reason: null,
      score,
      entry_price: 100,
      fee_rate: null,
      slippage_rate: null,
      volume_24h: 5000,
      btc_15m_change_pct: regime === 1 ? -1 : 1,
      eth_15m_change_pct: regime === 0 ? 1 : -1,
      rvol_5m: 2,
      rvol_15m: 2,
      ema21_distance_pct: 1,
      ema21_reference_json: null,
      vwap_distance_pct: -1,
      vwap_reference_json: null,
      market_breadth: breadth,
      data_time: SCAN,
      decision_time: DECISION,
      missing_data_json: "[]",
      journal_snapshot_json: JSON.stringify({
        at: SCAN, candle: SCAN, strategies: ["champion"], score, rsi: 55, adx: 25,
        macdHistogram: 0.5, atr: 2, vwap: 100, ema: [100, 100, 100, 100], trend: true,
        patterns: ["choch"], factors: ["breakout"], breadth, volume_24h: 5000,
      }),
      source_code_version: "akelma-a00-fixture",
      collection_period: PERIOD,
    });
    for (const horizon of [1, 4, 24]) {
      const target = targetFor(DECISION, horizon);
      followups.push({
        followup_id: `${candidateId}:${horizon}h`,
        candidate_id: candidateId,
        experiment_id: EXP,
        scan_time: SCAN,
        decision_time: DECISION,
        symbol,
        strategy: "champion",
        horizon_hours: horizon,
        target_time: target.targetTime,
        target_candle_open_time: target.open,
        target_candle_close_time: target.close,
        entry_price: 100,
        status: "recorded",
        close_price: closePrice,
        candle_open_time: target.open,
        candle_close_time: target.close,
        observed_at: target.close,
        return_pct: closePrice - 100,
        missing_reason: null,
        source_code_version: "akelma-a00-fixture",
        collection_period: PERIOD,
      });
      access.push({
        candidateId,
        horizonHours: horizon,
        firstVerifiedAccessAt: target.close + 1000,
        verified: true,
        provenanceVerified: true,
        provenance: {
          source: "akelma-a00-fixture",
          candidateId,
          horizonHours: horizon,
          recordedAt: target.close + 1000,
          verified: true,
          provenanceVerified: true,
        },
        evidenceIds: [`access:${candidateId}:${horizon}`],
      });
    }
    featureEvents.push({
      id: `feat-${candidateId}`,
      candidateId,
      name: "rsi",
      eventAt: SCAN - 10_000,
      availableAt: DECISION - 5000,
      decisionTime: DECISION,
      sequence: 1,
      sequenceVerified: true,
      closed: true,
      verified: true,
      value: 55,
      unit: "index",
      version: "rsi-14-v1",
      origin: "akelma-a00-fixture",
      provenanceVerified: true,
    });
  }
  return {
    scans,
    candidates,
    followups,
    featureEvents,
    access: { records: access },
    counts: { scans: scans.length, candidates: candidates.length, followups: followups.length },
  };
}

function makeManifest(dataset) {
  return {
    schemaVersion: "analysis-b4-audit-v1",
    sourceVersions: {
      b2Export: "analysis-b2-export-v1",
      b1Report: "analysis-b1-report-v1",
      b3Indicators: "analysis-b3-indicators-v1",
      collector: "akelma-a00-fixture",
    },
    experimentId: EXP,
    collectionPeriod: PERIOD,
    motor: "analysis-journal-core",
    engineBranch: "core",
    risk: {
      profile: { id: "1000/50/20", active: true, verified: true, capital: 1000, riskPct: 50, maxPositions: 20 },
      policy: "paper-only",
      policyVerified: true,
      provenance: "akelma-a00-fixture",
    },
    profile: { id: "1000/50/20", active: true, verified: true, capital: 1000, riskPct: 50, maxPositions: 20 },
    policy: { id: "paper-only", version: "1.0.0", hash: HASH_POLICY, verified: true },
    cutoff: CUTOFF,
    scanWatermark: SCAN,
    targetRule: "core_at_or_after",
    counts: { ...dataset.counts },
    parentId: null,
    scoreDefinitionId: SCORE_DEF,
    scoreOrigin: { id: "quant", verified: true },
    featureEvidenceVerified: true,
    featureSequenceVerified: true,
    candidateSummaryLimit: 20,
    featureEvents: clone(dataset.featureEvents),
  };
}

async function buildAkelmaChain(t) {
  const m = await modules();
  const dataset = makeAkelmaDataset();
  const manifest = makeManifest(dataset);
  const raw = new DatabaseSync(":memory:");
  t.after(() => raw.close());
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec(fs.readFileSync(path.resolve("server/analysis-journal-d1-schema-draft.sql"), "utf8"));
  for (const table of Object.keys(TABLE_COLUMNS)) {
    const columns = TABLE_COLUMNS[table];
    const rows = dataset[table === "analysis_scans" ? "scans" : table === "analysis_candidates" ? "candidates" : "followups"];
    const statement = raw.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`);
    for (const row of rows) statement.run(...columns.map(column => row[column] ?? null));
  }
  const fake = createFakeD1(raw);
  let next = CUTOFF;
  const route = m.route.createAnalysisB5ExportRoute({
    db: fake.db,
    ownerId: "owner-1",
    ownerAuth: async () => ({ verified: true, owner: true, userId: "owner-1" }),
    now: () => {
      const value = next;
      next += 1000;
      return value;
    },
    activeScope: { active: true, experimentId: EXP, collectionPeriod: PERIOD },
    verifyActiveScope: async scope => (
      scope.experimentId === EXP && scope.collectionPeriod === PERIOD
        ? { active: true, experimentId: EXP, collectionPeriod: PERIOD }
        : false
    ),
    synthetic: true,
  });
  const request = cursor => {
    const url = new URL("https://worker.example/analysis-export");
    url.searchParams.set("experiment_id", EXP);
    url.searchParams.set("collection_period", PERIOD);
    url.searchParams.set("limit", "2");
    if (cursor) url.searchParams.set("cursor", cursor);
    return new Request(url, { method: "GET" });
  };
  const responses = [];
  let cursor = null;
  do {
    const response = await route.handle(request(cursor));
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.status, "OK");
    responses.push(body);
    cursor = body.page.nextCursor;
    if (responses.length > 100) throw new Error("page loop");
  } while (cursor);
  const pages = responses.map(response => response.page);
  const rawBytes = { bytes: responses.map(response => response.rawBytes.bytes).join("\n"), encoding: "utf8" };
  manifest.rawSha256 = sha256(rawBytes.bytes);
  const firstAudit = m.audit.auditSnapshot({
    merged: m.b2.mergeAnalysisB2ExportPages(pages),
    manifest,
    rawPages: pages,
    featureEvents: dataset.featureEvents,
    rawBytes,
  });
  manifest.canonicalContentSha256 = firstAudit.snapshotId;
  manifest.rawContentBinding = {
    verified: true,
    canonicalContentSha256: firstAudit.snapshotId,
    rawSha256: manifest.rawSha256,
  };
  const chain = m.trusted.verifyB5ExportChain({
    responses,
    scope: { experimentId: EXP, collectionPeriod: PERIOD },
    manifest,
    featureEvents: dataset.featureEvents,
  });
  assert.equal(chain.status, "OK", JSON.stringify(chain.issues));
  assert.equal(chain.verified, true);
  assert.ok(chain.pageChain.pageCount >= 2);
  assert.equal(chain.pageChain.complete, true);
  const audit = chain.audit;
  assert.equal(audit.status, "OK", JSON.stringify(audit.issues));
  assert.equal(audit.rawHashVerified, true);
  assert.equal(audit.coverage.rawPagesVerified, true);
  assert.equal(audit.coverage.pageChainVerified, true);
  const b1 = m.b1.buildAnalysisB1Report(chain.merged, { now: audit.cutoff, targetRule: audit.targetRule });
  const b3 = m.b3.buildAnalysisB3Report(chain.merged, { now: audit.cutoff, targetRule: audit.targetRule });
  const labels = m.labels.buildLabels(audit, b1, b3, {
    merged: chain.merged,
    manifest,
    rawPages: pages,
    featureEvents: dataset.featureEvents,
    rawBytes,
    access: dataset.access,
    snapshotId: audit.snapshotId,
    targetRule: audit.targetRule,
  });
  assert.equal(labels.status, "OK", JSON.stringify({ issues: labels.issues, trainingIssues: labels.trainingIssues }));
  assert.equal(labels.trainingEvidence, true);
  const pooled = labels.overallLabels.filter(record => record.horizonHours === 4);
  assert.equal(pooled.length, SYMBOLS.length);
  return { m, dataset, manifest, responses, pages, rawBytes, chain, audit, b1, b3, labels, pooled };
}

function makeObservation(symbol, value) {
  const source = "web/quant.js:Quant.analyze";
  const sourceVersion = "quant.js:analyze-v1";
  const snapshotId = `quant-snap-${symbol}-${SCAN}`;
  return {
    indicatorId: "rsi",
    value,
    unit: "index",
    timeframe: "1h",
    experimentId: EXP,
    scanTime: SCAN,
    symbol,
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    decisionTime: DECISION,
    decisionTimeVerified: true,
    evidence: {
      source,
      sourceVersion,
      snapshotId,
      snapshotVerified: true,
      asOf: SCAN,
      asOfVerified: true,
      provenanceVerified: true,
      verified: true,
      provenance: {
        source,
        sourceVersion,
        snapshotId,
        asOf: SCAN,
        verified: true,
        experimentId: EXP,
        collectionPeriod: PERIOD,
        symbol,
      },
      eventTime: SCAN,
      verifiedAccessAt: SCAN + 1000,
      observedAt: SCAN + 1000,
      readyAt: SCAN + 2000,
      unit: "index",
      timeframe: "1h",
      lookback: 200,
      barsAvailable: 200,
      closed: true,
      candleCloseTime: SCAN,
      oldestBarOpenTime: SCAN - 200 * HOUR,
      latestBarOpenTime: SCAN - HOUR,
    },
  };
}

// Evidence flags are derived from the verified B5/B4 chain facts, never from
// label.labelValid/modelFitEligible or a caller supplied verified flag.
function deriveLabelEvidence(chainBundle, label) {
  const { chain, audit, labels, dataset } = chainBundle;
  const chainOk = chain.status === "OK" && chain.verified === true
    && audit.status === "OK" && audit.rawHashVerified === true
    && audit.coverage?.rawPagesVerified === true && audit.coverage?.pageChainVerified === true
    && labels.status === "OK" && labels.trainingEvidence === true;
  const [experimentId, scanTime, symbol] = label.K;
  const candidate = dataset.candidates.find(row => row.experiment_id === experimentId && row.scan_time === scanTime && row.symbol === symbol);
  const followup = dataset.followups.find(row => row.candidate_id === candidate?.candidate_id && row.horizon_hours === 4);
  const access = dataset.access.records.find(row => row.candidateId === candidate?.candidate_id && row.horizonHours === 4);
  const targetMatches = Boolean(followup)
    && followup.target_time === TARGET_TIME
    && followup.target_candle_open_time === TARGET_OPEN
    && followup.target_candle_close_time === TARGET_CLOSE
    && label.targetTime === TARGET_TIME
    && label.targetCandleOpenTime === TARGET_OPEN
    && label.targetCandleCloseTime === TARGET_CLOSE
    && label.endAt === TARGET_CLOSE;
  const decisionMatches = Boolean(candidate)
    && candidate.decision_time === DECISION
    && candidate.scan_time === SCAN
    && label.decisionTime === DECISION
    && candidate.decision_time !== candidate.scan_time;
  const priceMatches = Boolean(candidate && followup)
    && candidate.entry_price === 100
    && followup.entry_price === candidate.entry_price
    && followup.close_price > 0
    && approx(label.G, 100 * (followup.close_price / followup.entry_price - 1));
  const closeMatches = Boolean(followup)
    && followup.status === "recorded"
    && priceMatches
    && followup.observed_at === followup.target_candle_close_time;
  const accessMatches = Boolean(access)
    && access.firstVerifiedAccessAt === label.availableAt
    && label.availableAt === ACCESS_AT
    && label.availableAt > label.endAt
    && label.availableAt <= audit.cutoff
    && access.verified === true && access.provenanceVerified === true;
  return {
    K: label.K,
    horizonHours: 4,
    snapshotId: audit.snapshotId,
    source: label.source,
    sourceVersion: "b4-labels-v1",
    decisionTime: label.decisionTime,
    availableAt: label.availableAt,
    evidenceIds: label.evidenceIds,
    // B4 pooled labels omit referencePrice/verifiedClose; these values are
    // projected only from the verified candidate/followup rows above.
    ...(chainOk && decisionMatches && targetMatches && priceMatches
      ? { referencePrice: candidate.entry_price, verifiedClose: followup.close_price }
      : {}),
    decisionTimeVerified: Boolean(chainOk && decisionMatches),
    closeVerified: Boolean(chainOk && targetMatches && closeMatches),
    accessVerified: Boolean(chainOk && accessMatches),
    provenanceVerified: Boolean(chainOk && candidate && followup && targetMatches && labels.trainingEvidence === true),
  };
}

function makePanelInput(chainBundle, options = {}) {
  const observations = SYMBOLS.map((symbol, index) => makeObservation(symbol, 45 + index * 6));
  const labelRows = options.labels ?? clone(chainBundle.pooled);
  const labelEvidence = Object.hasOwn(options, "labelEvidence")
    ? options.labelEvidence
    : chainBundle.pooled.map(label => deriveLabelEvidence(chainBundle, label));
  return {
    observations,
    labels: labelRows,
    labelEvidence,
    scope: { ...SCOPE },
    boundaries: options.boundaries ?? BOUNDARIES,
    cutoff: options.cutoff ?? CUTOFF,
  };
}

test("A00-1 B5 trusted-reader sayfalı ham export -> B4 audit + pooled 4h label -> C1.2a paneli aynı K/ayrı decisionTime/kanıt alanlarını doğrular", async t => {
  const chainBundle = await buildAkelmaChain(t);
  const { m, audit, pooled, dataset } = chainBundle;
  const label = clone(pooled.find(record => record.symbol === "AAA"));
  assert.deepEqual(label.K, [EXP, SCAN, "AAA"]);
  assert.equal(label.K[1], SCAN);
  assert.equal(label.decisionTime, DECISION);
  assert.notEqual(label.decisionTime, label.K[1]);
  assert.equal(label.targetTime, TARGET_TIME);
  assert.equal(label.targetCandleOpenTime, TARGET_OPEN);
  assert.equal(label.targetCandleCloseTime, TARGET_CLOSE);
  assert.equal(label.endAt, TARGET_CLOSE);
  const candidate = dataset.candidates.find(row => row.candidate_id === "c-0-AAA");
  const followup = dataset.followups.find(row => row.candidate_id === "c-0-AAA" && row.horizon_hours === 4);
  assert.equal(candidate.entry_price, 100);
  assert.equal(followup.close_price, 102);
  assert.equal(label.availableAt, ACCESS_AT);
  assert.equal(label.availableAt, dataset.access.records.find(row => row.candidateId === "c-0-AAA" && row.horizonHours === 4).firstVerifiedAccessAt);
  assert.ok(label.availableAt > label.endAt);
  assert.equal(label.source, "b1.overall");
  assert.equal(label.collectionPeriod, PERIOD);
  assert.equal(label.labelValid, true);
  assert.equal(label.modelFitEligible, true);
  assert.equal(approx(label.G, 2), true);
  assert.equal(approx(label.G, 100 * (followup.close_price / candidate.entry_price - 1)), true);
  // Production compatibility gap measured, not hidden: B4 pooled labels do
  // not emit referencePrice/verifiedClose, scoreDefinitionId or C1 flags.
  assert.equal(Object.hasOwn(label.gross, "entryRef"), false);
  assert.equal(Object.hasOwn(label.gross, "targetClose"), false);
  assert.equal(Object.hasOwn(label, "referencePrice"), false);
  assert.equal(Object.hasOwn(label, "verifiedClose"), false);
  assert.equal(Object.hasOwn(label, "scoreDefinitionId"), false);
  assert.equal(Object.hasOwn(label, "closeVerified"), false);
  assert.equal(Object.hasOwn(label, "accessVerified"), false);
  assert.equal(Object.hasOwn(label, "provenanceVerified"), false);
  assert.equal(Object.hasOwn(label, "decisionTimeVerified"), false);

  const report = m.info.buildInformationPanel(makePanelInput(chainBundle));
  assert.equal(report.version, "analysis-c1-information-v1");
  assert.equal(report.status, "OK", JSON.stringify({ reasons: report.reasons, issues: report.issues, labels: report.labels?.summary }));
  assert.equal(report.canTrade, false);
  assert.equal(report.canChangePolicy, false);
  assert.equal(report.usesFutureData, false);
  const row = report.panel.rows.find(item => item.K[2] === "AAA");
  assert.ok(row);
  assert.deepEqual(row.K, [EXP, SCAN, "AAA"]);
  assert.equal(row.scanTime, SCAN);
  assert.equal(row.decisionTime, DECISION);
  assert.notEqual(row.decisionTime, row.scanTime);
  assert.equal(row.collectionPeriod, PERIOD);
  assert.equal(row.scoreDefinitionId, SCORE_DEF);
  assert.equal(row.split, "train");
  assert.equal(row.purgedFromTrain, false);
  assert.equal(row.featureValid, true);
  assert.equal(row.validOutcome, true);
  assert.equal(row.paired, true);
  assert.equal(row.labelStatus, "valid");
  assert.equal(row.targetTime, TARGET_TIME);
  assert.equal(row.endAt, TARGET_CLOSE);
  assert.equal(row.availableAt, ACCESS_AT);
  assert.equal(approx(row.G, 2), true);
  assert.equal(row.Y, true);
  assert.equal(row.conflict, false);
  assert.equal(report.labels.summary.valid, SYMBOLS.length);
  assert.equal(report.coverage.overall.paired, SYMBOLS.length);
  assert.equal(report.holdout.locked, true);
  assert.equal(audit.coverage.scope.experimentId, EXP);
  assert.equal(audit.coverage.scope.collectionPeriod, PERIOD);
});

test("A00-1 eksik/çelişkili kanıt ABSTAIN/BLOCKED olur; labelValid/modelFitEligible kanıt yerine geçmez", async t => {
  const chainBundle = await buildAkelmaChain(t);
  const { m } = chainBundle;

  // Real B4 pooled row alone (labelValid/modelFitEligible true) is not proof.
  const missing = m.info.buildInformationPanel(makePanelInput(chainBundle, { labelEvidence: [] }));
  assert.equal(missing.status, "ABSTAIN", JSON.stringify(missing.issues));
  const missingRow = missing.panel.rows.find(item => item.K[2] === "AAA");
  assert.equal(missingRow.featureValid, true);
  assert.equal(missingRow.validOutcome, false);
  assert.equal(missingRow.paired, false);
  assert.equal(missingRow.G, null);
  assert.ok(["missing", "invalid"].includes(missingRow.labelStatus));
  assert.ok(missingRow.reasons.includes("close_unverified"));
  assert.ok(missingRow.reasons.includes("access_unverified"));
  assert.ok(missingRow.reasons.includes("label_provenance_unverified"));
  assert.ok(missingRow.reasons.includes("decision_time_unverified"));
  assert.ok(missingRow.reasons.includes("reference_price_invalid"));
  assert.ok(missingRow.reasons.includes("verified_close_invalid"));

  // Same K, conflicting label values are quarantined and BLOCKED.
  const duplicateInput = makePanelInput(chainBundle);
  const conflicting = clone(duplicateInput.labels.find(record => record.symbol === "AAA"));
  conflicting.gross = { ...conflicting.gross, targetClose: 103, value: 3, G: 3 };
  conflicting.value = 3;
  conflicting.G = 3;
  duplicateInput.labels.push(conflicting);
  const blocked = m.info.buildInformationPanel(duplicateInput);
  assert.equal(blocked.status, "BLOCKED", JSON.stringify(blocked.issues));
  assert.equal(blocked.blocked, true);
  const conflictRow = blocked.panel.rows.find(item => item.K[2] === "AAA");
  assert.equal(conflictRow.conflict, true);
  assert.equal(conflictRow.quarantined, true);
  assert.equal(conflictRow.paired, false);
  assert.equal(conflictRow.validOutcome, false);
  assert.equal(conflictRow.G, null);

  // Same K, different decisionTime is also a conflict, not a silent merge.
  const timeInput = makePanelInput(chainBundle);
  const wrongTime = clone(timeInput.labels.find(record => record.symbol === "BBB"));
  wrongTime.decisionTime = DECISION + 60_000;
  timeInput.labels.push(wrongTime);
  const timeBlocked = m.info.buildInformationPanel(timeInput);
  assert.equal(timeBlocked.status, "BLOCKED", JSON.stringify(timeBlocked.issues));
  const timeRow = timeBlocked.panel.rows.find(item => item.K[2] === "BBB");
  assert.equal(timeRow.decisionTime, null);
  assert.ok(timeRow.reasons.includes("decision_time_conflict"));
  assert.equal(timeRow.paired, false);

  // Missing referencePrice/verifiedClose evidence is not filled or guessed.
  const missingPriceInput = makePanelInput(chainBundle);
  for (const row of missingPriceInput.labels) {
    row.gross = { ...row.gross };
    delete row.gross.entryRef;
    delete row.gross.targetClose;
  }
  for (const evidence of missingPriceInput.labelEvidence) {
    delete evidence.referencePrice;
    delete evidence.verifiedClose;
  }
  const missingPrice = m.info.buildInformationPanel(missingPriceInput);
  assert.equal(missingPrice.status, "ABSTAIN");
  const missingPriceRow = missingPrice.panel.rows.find(item => item.K[2] === "AAA");
  assert.equal(missingPriceRow.validOutcome, false);
  assert.equal(missingPriceRow.paired, false);
  assert.ok(missingPriceRow.reasons.includes("reference_price_invalid"));
  assert.ok(missingPriceRow.reasons.includes("verified_close_invalid"));
});

test("A00-1 gelecekteki veri ve holdout sızıntısı C1.2a paneline girmez", async t => {
  const chainBundle = await buildAkelmaChain(t);
  const { m } = chainBundle;

  // Feature evidence after decisionTime is rejected.
  const futureInput = makePanelInput(chainBundle);
  const futureObservation = futureInput.observations.find(item => item.symbol === "AAA");
  futureObservation.evidence.eventTime = DECISION + HOUR;
  futureObservation.evidence.verifiedAccessAt = DECISION + HOUR + 1000;
  futureObservation.evidence.observedAt = futureObservation.evidence.verifiedAccessAt;
  futureObservation.evidence.readyAt = DECISION + HOUR + 2000;
  const futureReport = m.info.buildInformationPanel(futureInput);
  assert.equal(futureReport.validation.summary.futureData, 1);
  assert.equal(futureReport.status, "ABSTAIN");
  const futureRow = futureReport.panel.rows.find(item => item.K[2] === "AAA");
  assert.equal(futureRow.featureValid, false);
  assert.equal(futureRow.paired, false);

  // Label access after cutoff is late/future and never becomes a valid outcome.
  const lateInput = makePanelInput(chainBundle, { cutoff: ACCESS_AT - 500 });
  const lateReport = m.info.buildInformationPanel(lateInput);
  assert.equal(lateReport.status, "ABSTAIN");
  const lateRow = lateReport.panel.rows.find(item => item.K[2] === "AAA");
  assert.equal(lateRow.validOutcome, false);
  assert.equal(lateRow.paired, false);
  assert.equal(lateRow.G, null);
  assert.equal(lateRow.labelStatus, "late");
  assert.ok(lateRow.reasons.includes("future_label_access"));

  // Target not due yet is immature, never backfilled.
  const immatureInput = makePanelInput(chainBundle, { cutoff: TARGET_CLOSE - 1 });
  const immatureReport = m.info.buildInformationPanel(immatureInput);
  const immatureRow = immatureReport.panel.rows.find(item => item.K[2] === "AAA");
  assert.equal(immatureRow.immature, true);
  assert.equal(immatureRow.due, false);
  assert.equal(immatureRow.validOutcome, false);
  assert.equal(immatureRow.paired, false);
  assert.equal(immatureRow.G, null);
  assert.equal(immatureRow.labelStatus, "immature");

  // Holdout scan is redacted: no rows, labels or feature values leak.
  const holdoutReport = m.info.buildInformationPanel(makePanelInput(chainBundle, {
    boundaries: {
      trainStartAt: SCAN - 100 * HOUR,
      validationStartAt: SCAN - 60 * HOUR,
      testStartAt: SCAN - 30 * HOUR,
      holdoutStartAt: SCAN - 24 * HOUR,
      holdoutEndAt: SCAN + 24 * HOUR,
    },
  }));
  assert.equal(holdoutReport.holdout.locked, true);
  assert.equal(holdoutReport.holdout.exposeRecords, false);
  assert.equal(holdoutReport.holdout.exposeLabels, false);
  assert.equal(holdoutReport.holdout.exposeFeatureValues, false);
  assert.equal(holdoutReport.holdout.count, SYMBOLS.length);
  assert.equal(holdoutReport.panel.rows.length, 0);
  assert.equal(holdoutReport.labels.rows.length, 0);
  assert.equal(holdoutReport.validation.observations.length, 0);
  assert.equal(JSON.stringify(holdoutReport.holdout).includes("AAA"), false);
  assert.equal(holdoutReport.splits.holdout.locked, true);
});

test("A00-2 supportResistance registry 11/21 tanımı Quant.slice(-11,-1)/(-21,-1) 10/20 sınır mumlarıyla ölçülür", async () => {
  const { registry } = await modules();
  const definition = registry.getIndicatorDefinition("supportResistance");
  assert.equal(definition.timeframe, "1h");
  assert.equal(definition.lookback, 200);
  assert.match(definition.definition, /11/);
  assert.match(definition.definition, /21/);

  const count = 200;
  const start = SCAN - count * HOUR;
  const rows = Array.from({ length: count }, (_, index) => {
    const time = start + index * HOUR;
    return [time, 100, 101, 99, 100, 1000, 100000];
  });
  // Previous 11-bar window includes index N-12; Quant slice(-11,-1) starts at N-11.
  rows[count - 12][3] = 90;
  rows[count - 11][3] = 95;
  // Previous 21-bar window includes index N-22; Quant slice(-21,-1) starts at N-21.
  rows[count - 22][2] = 200;
  rows[count - 21][2] = 150;
  const end = rows[count - 1][0] + HOUR;
  const snapshot = Quant.analyze(rows, end, HOUR);
  assert.ok(snapshot);
  assert.equal(snapshot.support, 95);
  assert.equal(snapshot.resistance, 150);
  assert.equal(Math.min(...rows.slice(-12, -1).map(row => row[3])), 90);
  assert.equal(Math.min(...rows.slice(-11, -1).map(row => row[3])), 95);
  assert.equal(Math.max(...rows.slice(-22, -1).map(row => row[2])), 200);
  assert.equal(Math.max(...rows.slice(-21, -1).map(row => row[2])), 150);
  assert.equal(rows.slice(-11, -1).length, 10);
  assert.equal(rows.slice(-21, -1).length, 20);
  // Measured discrepancy: registry text says 11/21 closed bars; code uses 10/20.
  assert.notEqual(snapshot.support, Math.min(...rows.slice(-12, -1).map(row => row[3])));
  assert.notEqual(snapshot.resistance, Math.max(...rows.slice(-22, -1).map(row => row[2])));
});

test("A00-3 raw OBV ve normalize OBV ayrı tanımlardır; normalize OBV raw obv kimliğine karışmaz", async () => {
  const { registry } = await modules();
  const obv = registry.getIndicatorDefinition("obv");
  assert.equal(obv.unit, "base_volume");
  assert.equal(obv.timeframe, "1h");
  assert.equal(obv.lookback, 21);
  assert.deepEqual([...obv.requiredFields], ["baseVolume", "closePrices"]);
  assert.equal(obv.sourceAvailable, false);
  assert.deepEqual([...obv.sources], []);
  assert.match(obv.definition, /OBV/);

  // There is no separate normalized OBV definition or alias in the registry yet.
  assert.equal(registry.getIndicatorDefinition("obvNormalized"), null);
  assert.equal(registry.getIndicatorDefinition("normalizedObv"), null);
  assert.equal(registry.getIndicatorDefinition("obv_normalized"), null);
  assert.deepEqual(obv.idAliases.filter(alias => /norm/i.test(alias)), []);
  const obvEntries = registry.listIndicatorDefinitions().filter(item => /obv/i.test(item.id) || /obv/i.test(item.label));
  assert.deepEqual(obvEntries.map(item => item.id), ["obv"]);

  // A normalized OBV (0-100 or ratio unit) cannot be passed as raw OBV.
  const baseObservation = makeObservation("AAA", 55);
  const normalized = {
    ...baseObservation,
    indicatorId: "obv",
    value: 55,
    unit: "index",
    timeframe: "1h",
    decisionTime: DECISION,
    evidence: {
      ...baseObservation.evidence,
      unit: "index",
      timeframe: "1h",
      lookback: 21,
      barsAvailable: 21,
      source: "web/quant.js:Quant.analyze",
      sourceVersion: "quant.js:analyze-v1",
      provenance: {
        ...baseObservation.evidence.provenance,
        source: "web/quant.js:Quant.analyze",
        sourceVersion: "quant.js:analyze-v1",
      },
      field: "baseVolume",
      closed: true,
      candleCloseTime: SCAN,
      oldestBarOpenTime: SCAN - 21 * HOUR,
      latestBarOpenTime: SCAN - HOUR,
    },
  };
  const normalizedResult = registry.validateIndicatorObservation(normalized);
  assert.equal(normalizedResult.valid, false);
  assert.equal(normalizedResult.value, null);
  assert.equal(normalizedResult.category, "unknown");
  assert.equal(normalizedResult.status, "unknown_source");

  const raw = clone(normalized);
  raw.unit = "base_volume";
  raw.value = 1000;
  raw.evidence = {
    ...raw.evidence,
    unit: "base_volume",
    timeframe: "1h",
    lookback: 21,
    barsAvailable: 21,
    source: "anything",
    sourceVersion: "anything",
    provenance: { ...raw.evidence.provenance, source: "anything", sourceVersion: "anything" },
  };
  const rawResult = registry.validateIndicatorObservation(raw);
  assert.equal(rawResult.valid, false);
  assert.equal(rawResult.value, null);
  assert.equal(rawResult.status, "unknown_source");
});

test("A00-3 Quant 0-100 score ile MultiStrategy score kimlikleri farklıdır ve birbirine karışmaz", async () => {
  const { registry } = await modules();
  const quantScore = registry.getIndicatorDefinition("score");
  assert.equal(quantScore.unit, "point");
  assert.equal(quantScore.min, 0);
  assert.equal(quantScore.max, 100);
  assert.equal(quantScore.b3Historical, true);
  assert.deepEqual([...quantScore.allowedSources], ["web/quant.js:Quant.analyze"]);
  assert.equal(quantScore.sourceVersion, "quant.js:analyze-v1");
  assert.match(quantScore.definition, /Quant\.analyze/);
  assert.equal(registry.listIndicatorDefinitions().some(item => item.allowedSources.some(source => /strategy-multi/i.test(source))), false);

  // Quant score is bounded 0..100 on a valid 200-bar series.
  const count = 200;
  const start = SCAN - count * HOUR;
  const rows = Array.from({ length: count }, (_, index) => {
    const time = start + index * HOUR;
    const price = 100 + index * 0.05;
    return [time, price, price + 0.5, price - 0.5, price + 0.1, 1000, 100000];
  });
  const quantSnapshot = Quant.analyze(rows, rows[count - 1][0] + HOUR, HOUR);
  assert.ok(quantSnapshot);
  assert.ok(quantSnapshot.score >= 0 && quantSnapshot.score <= 100);

  // MultiStrategy uses a different 5m/15m flag formula and exposes no
  // scoreDefinitionId; its score cannot be validated as the Quant "score".
  const captured = Date.UTC(2026, 0, 15, 10, 0, 0);
  const fiveMin = 300_000;
  const bars = Array.from({ length: 96 }, (_, index) => {
    const time = captured - (96 - index) * fiveMin;
    const close = 100 + index * 0.02;
    return [time, close - 0.01, close + 0.05, close - 0.05, close, 1000];
  });
  const hourly = {
    atr: 2,
    price: bars[95][4],
    entry: true,
    exit: false,
    upperTrend: true,
    indicators: { trend: true, macd: true },
  };
  const multi = MultiStrategy.evaluate(hourly, bars, captured, "simple");
  assert.ok(multi);
  assert.equal(Number.isFinite(multi.score), true);
  assert.equal(Object.hasOwn(multi, "scoreDefinitionId"), false);
  assert.deepEqual(multi.chosen.length > 0, true);

  const multiObservation = {
    ...makeObservation("AAA", multi.score),
    indicatorId: "score",
    value: multi.score,
    unit: "point",
    timeframe: "1h",
    scoreDefinitionId: "multi-strategy-score-v1",
    decisionTime: DECISION,
    evidence: {
      ...makeObservation("AAA", multi.score).evidence,
      source: "web/strategy-multi.js:MultiStrategy.evaluate",
      sourceVersion: "strategy-multi-v1",
      unit: "point",
      timeframe: "1h",
      lookback: 200,
      barsAvailable: 200,
      provenance: {
        ...makeObservation("AAA", multi.score).evidence.provenance,
        source: "web/strategy-multi.js:MultiStrategy.evaluate",
        sourceVersion: "strategy-multi-v1",
      },
    },
  };
  const multiResult = registry.validateIndicatorObservation(multiObservation);
  assert.equal(multiResult.valid, false);
  assert.equal(multiResult.value, null);
  assert.equal(multiResult.category, "unknown");
  assert.equal(multiResult.status, "unknown_source");
  assert.notEqual(multiObservation.scoreDefinitionId, quantScore.sourceVersion);
  assert.notEqual(multiObservation.scoreDefinitionId, "score-v1");
});

test("A00-1b üretim köprüsü trusted-reader ham export + yeniden hesaplanan audit ile B4 pooled 4h label kanıtını C1 paneline aktarır", async t => {
  const chainBundle = await buildAkelmaChain(t);
  const { m, chain, audit, labels, dataset } = chainBundle;
  const options = {
    chain,
    labels,
    access: dataset.access,
    scope: SCOPE,
    cutoff: CUTOFF,
  };
  const transfer = m.transfer.transferB4LabelsToC1(options);
  assert.equal(transfer.status, "OK", JSON.stringify({ issues: transfer.issues, blocked: transfer.blockedIssues, abstain: transfer.abstainIssues }));
  assert.equal(transfer.verified, true);
  assert.equal(transfer.canTrade, false);
  assert.equal(transfer.canChangePolicy, false);
  assert.equal(transfer.fabricatesHistory, false);
  assert.equal(transfer.usesFutureData, false);
  assert.equal(transfer.snapshotId, audit.snapshotId);
  assert.equal(transfer.scoreDefinitionId, SCORE_DEF);
  assert.equal(transfer.channelComplete, true);
  assert.equal(transfer.labelEvidence.length, SYMBOLS.length);
  for (const evidence of transfer.labelEvidence) {
    const symbol = evidence.K[2];
    const candidate = dataset.candidates.find(row => row.experiment_id === EXP && row.scan_time === SCAN && row.symbol === symbol);
    const followup = dataset.followups.find(row => row.candidate_id === candidate.candidate_id && row.horizon_hours === 4);
    const access = dataset.access.records.find(row => row.candidateId === candidate.candidate_id && row.horizonHours === 4);
    assert.deepEqual(evidence.K, [EXP, SCAN, symbol]);
    assert.equal(evidence.horizonHours, 4);
    assert.equal(evidence.snapshotId, audit.snapshotId);
    assert.equal(evidence.scoreDefinitionId, SCORE_DEF);
    assert.equal(evidence.decisionTime, DECISION);
    assert.equal(evidence.availableAt, access.firstVerifiedAccessAt);
    assert.equal(evidence.referencePrice, candidate.entry_price);
    assert.equal(evidence.verifiedClose, followup.close_price);
    assert.equal(evidence.decisionTimeVerified, true);
    assert.equal(evidence.closeVerified, true);
    assert.equal(evidence.accessVerified, true);
    assert.equal(evidence.provenanceVerified, true);
  }
  // Input B4 labels stay untouched; evidence projection lives in production code.
  assert.equal(Object.hasOwn(labels.overallLabels[0], "referencePrice"), false);
  assert.equal(Object.hasOwn(labels.overallLabels[0], "verifiedClose"), false);
  assert.equal(Object.hasOwn(labels.overallLabels[0], "scoreDefinitionId"), false);

  const report = m.transfer.buildC1InformationPanelFromB4({
    ...options,
    observations: makePanelInput(chainBundle).observations,
    boundaries: BOUNDARIES,
  });
  assert.equal(report.status, "OK", JSON.stringify({ reasons: report.reasons, transfer: report.transfer }));
  assert.equal(report.transfer.status, "OK");
  assert.equal(report.transfer.snapshotId, audit.snapshotId);
  assert.equal(report.transfer.scoreDefinitionId, SCORE_DEF);
  assert.equal(report.canTrade, false);
  assert.equal(report.usesFutureData, false);
  const row = report.panel.rows.find(item => item.K[2] === "AAA");
  assert.equal(row.scoreDefinitionId, SCORE_DEF);
  assert.equal(row.collectionPeriod, PERIOD);
  assert.equal(row.decisionTime, DECISION);
  assert.equal(row.availableAt, ACCESS_AT);
  assert.equal(approx(row.G, 2), true);
  assert.equal(row.paired, true);
  assert.equal(row.validOutcome, true);
  assert.equal(report.panel.rows.find(item => item.K[2] === "BBB").availableAt, ACCESS_AT);
});

test("A00-1b eksik/çelişkili kanıt ve kurcalanmış ham export/audit ABSTAIN/BLOCKED olur; caller flag kanıt yerine geçmez", async t => {
  const chainBundle = await buildAkelmaChain(t);
  const { m, chain, labels, dataset } = chainBundle;
  const observations = makePanelInput(chainBundle).observations;
  const baseOptions = () => ({
    chain,
    labels,
    access: dataset.access,
    scope: SCOPE,
    cutoff: CUTOFF,
  });

  // Missing access evidence is never filled from labelValid/modelFitEligible.
  const noAccess = m.transfer.transferB4LabelsToC1({ ...baseOptions(), access: [] });
  assert.equal(noAccess.status, "ABSTAIN", JSON.stringify({ issues: noAccess.issues }));
  assert.ok(noAccess.issues.includes("label_access_unverified"));
  assert.equal(noAccess.labelEvidence.every(item => item.accessVerified === false), true);
  const noAccessPanel = m.transfer.buildC1InformationPanelFromB4({
    ...baseOptions(),
    access: [],
    observations,
    boundaries: BOUNDARIES,
  });
  assert.equal(noAccessPanel.status, "ABSTAIN");
  assert.equal(noAccessPanel.panel.rows.some(item => item.validOutcome === true && item.paired === true), false);
  assert.equal(noAccessPanel.panel.rows.find(item => item.K[2] === "AAA").paired, false);

  // Caller-supplied flags on B4 labels cannot replace missing raw/access evidence.
  const flaggedLabels = clone(labels);
  flaggedLabels.overallLabels = flaggedLabels.overallLabels.map(record => ({
    ...record,
    closeVerified: true,
    accessVerified: true,
    provenanceVerified: true,
    decisionTimeVerified: true,
    labelValid: true,
    modelFitEligible: true,
  }));
  const flaggedTransfer = m.transfer.transferB4LabelsToC1({ ...baseOptions(), labels: flaggedLabels, access: [] });
  assert.equal(flaggedTransfer.status, "ABSTAIN");
  assert.equal(flaggedTransfer.labelEvidence.every(item => item.accessVerified === false), true);
  const flaggedPanel = m.transfer.buildC1InformationPanelFromB4({
    ...baseOptions(),
    labels: flaggedLabels,
    access: [],
    observations,
    boundaries: BOUNDARIES,
  });
  assert.equal(flaggedPanel.status, "ABSTAIN");
  assert.equal(flaggedPanel.panel.rows.find(item => item.K[2] === "AAA").paired, false);

  // Tampered trusted-reader raw export bytes must not produce OK evidence.
  const tamperedChain = { ...chain, rawBytes: { ...chain.rawBytes, bytes: `${chain.rawBytes.bytes}\n` } };
  const tampered = m.transfer.transferB4LabelsToC1({ ...baseOptions(), chain: tamperedChain });
  assert.equal(tampered.status, "BLOCKED", JSON.stringify({ issues: tampered.issues }));
  assert.equal(tampered.verified, false);
  const tamperedPanel = m.transfer.buildC1InformationPanelFromB4({
    ...baseOptions(),
    chain: tamperedChain,
    observations,
    boundaries: BOUNDARIES,
  });
  assert.equal(tamperedPanel.status, "BLOCKED");
  assert.equal(tamperedPanel.blocked, true);

  // A supplied audit snapshotId is checked against recomputed audit.
  const fakeAuditChain = { ...chain, audit: { ...chain.audit, snapshotId: "f".repeat(64) } };
  const fakeAudit = m.transfer.transferB4LabelsToC1({ ...baseOptions(), chain: fakeAuditChain });
  assert.equal(fakeAudit.status, "BLOCKED");
  assert.ok(fakeAudit.issues.includes("supplied_audit_snapshot_mismatch"));

  // A pooled label whose recorded gross contradicts raw prices is a conflict.
  const wrongLabels = clone(labels);
  const wrongAaa = wrongLabels.overallLabels.find(record => record.K[2] === "AAA" && record.horizonHours === 4);
  wrongAaa.gross = { ...wrongAaa.gross, G: 3, value: 3 };
  wrongAaa.G = 3;
  wrongAaa.value = 3;
  const mismatch = m.transfer.transferB4LabelsToC1({ ...baseOptions(), labels: wrongLabels });
  assert.equal(mismatch.status, "BLOCKED", JSON.stringify({ issues: mismatch.issues }));
  assert.ok(mismatch.issues.includes("label_gross_formula_mismatch"));

  // Access time conflict is blocked, not resolved by trusting one flag.
  const conflictingAccess = clone(dataset.access);
  conflictingAccess.records.push({
    ...conflictingAccess.records.find(row => row.candidateId === "c-0-AAA" && row.horizonHours === 4),
    firstVerifiedAccessAt: ACCESS_AT + 5000,
    evidenceIds: ["access:c-0-AAA:4:conflict"],
  });
  const accessConflict = m.transfer.transferB4LabelsToC1({ ...baseOptions(), access: conflictingAccess });
  assert.equal(accessConflict.status, "BLOCKED", JSON.stringify({ issues: accessConflict.issues }));
  assert.ok(accessConflict.issues.includes("label_access_evidence_conflict"));
});

test("A00-1c köprü caller bayrakları, sadece scope puan kimliği ve erken/gelecek erişimle kanıt uydurmaz", async t => {
  const chainBundle = await buildAkelmaChain(t);
  const { m, chain, labels, dataset } = chainBundle;

  // Flags-only access records without scoped provenance are rejected.
  const flagsOnlyAccess = clone(dataset.access);
  flagsOnlyAccess.records = flagsOnlyAccess.records.map(record => {
    const copy = { ...record, verified: true, provenanceVerified: true };
    delete copy.provenance;
    return copy;
  });
  const noProvenance = m.transfer.transferB4LabelsToC1({
    chain, labels, access: flagsOnlyAccess, scope: SCOPE, cutoff: CUTOFF,
  });
  assert.equal(noProvenance.status, "ABSTAIN", JSON.stringify({ issues: noProvenance.issues }));
  assert.ok(noProvenance.issues.includes("label_access_unverified"));
  assert.equal(noProvenance.labelEvidence.every(item => item.accessVerified === false), true);

  // Access before the real 14:05 close is not valid.
  const beforeClose = clone(dataset.access);
  beforeClose.records = beforeClose.records.map(record => record.candidateId === "c-0-AAA" && record.horizonHours === 4
    ? {
      ...record,
      firstVerifiedAccessAt: TARGET_CLOSE - 1000,
      provenance: { ...record.provenance, recordedAt: TARGET_CLOSE - 1000 },
    }
    : record);
  const early = m.transfer.transferB4LabelsToC1({
    chain, labels, access: beforeClose, scope: SCOPE, cutoff: CUTOFF,
  });
  assert.notEqual(early.status, "OK", JSON.stringify({ issues: early.issues }));
  assert.ok(early.issues.some(issue => issue.includes("access") || issue.includes("available")));

  // Access after the frozen cutoff / in the future is blocked.
  const futureAccess = clone(dataset.access);
  futureAccess.records = futureAccess.records.map(record => record.candidateId === "c-0-AAA" && record.horizonHours === 4
    ? {
      ...record,
      firstVerifiedAccessAt: CUTOFF + 60_000,
      provenance: { ...record.provenance, recordedAt: CUTOFF + 60_000 },
    }
    : record);
  const future = m.transfer.transferB4LabelsToC1({
    chain, labels, access: futureAccess, scope: SCOPE, cutoff: CUTOFF,
  });
  assert.notEqual(future.status, "OK", JSON.stringify({ issues: future.issues }));
  assert.ok(future.issues.some(issue => issue.includes("access_after_cutoff") || issue.includes("available")));

  // scope.scoreDefinitionId alone is not proof: no manifest binding => not OK.
  const noScoreChain = clone(chain);
  delete noScoreChain.manifest.scoreDefinitionId;
  const noScore = m.transfer.transferB4LabelsToC1({
    chain: noScoreChain, labels, access: dataset.access, scope: SCOPE, cutoff: CUTOFF,
  });
  assert.notEqual(noScore.status, "OK", JSON.stringify({ issues: noScore.issues }));
  assert.ok(noScore.status === "BLOCKED" || noScore.issues.includes("score_definition_missing"));

  // A forged label snapshot/score binding or mismatching supplied score id conflicts.
  const wrongScope = m.transfer.transferB4LabelsToC1({
    chain, labels, access: dataset.access, scope: { ...SCOPE, scoreDefinitionId: "other-score" }, cutoff: CUTOFF,
  });
  assert.equal(wrongScope.status, "BLOCKED", JSON.stringify({ issues: wrongScope.issues }));
  assert.ok(wrongScope.issues.includes("score_definition_mismatch"));
});

test("A00-1d erişim kanıtı ve puan kimliği doğrulanmış manifest/erişim/satır kanıtına bağlanır; dış provenance ve chain puan alanı geçmez", async t => {
  const chainBundle = await buildAkelmaChain(t);
  const { m, chain, labels, dataset } = chainBundle;

  // Forged provenance source that is not a verified manifest source version fails.
  const forgedSource = clone(dataset.access);
  forgedSource.records = forgedSource.records.map(record => ({
    ...record,
    provenance: { ...record.provenance, source: "forged-source" },
  }));
  const forged = m.transfer.transferB4LabelsToC1({
    chain, labels, access: forgedSource, scope: SCOPE, cutoff: CUTOFF,
  });
  assert.equal(forged.status, "ABSTAIN", JSON.stringify(forged.issues));
  assert.ok(forged.issues.includes("label_access_unverified"));
  assert.equal(forged.labelEvidence.every(item => item.accessVerified === false), true);

  // provenance.recordedAt must equal the verified access time; a mismatched
  // recorded time is not accepted even when flags are true.
  const recordedMismatch = clone(dataset.access);
  recordedMismatch.records = recordedMismatch.records.map(record => record.candidateId === "c-0-AAA" && record.horizonHours === 4
    ? { ...record, provenance: { ...record.provenance, recordedAt: record.firstVerifiedAccessAt - 1000 } }
    : record);
  const mismatch = m.transfer.transferB4LabelsToC1({
    chain, labels, access: recordedMismatch, scope: SCOPE, cutoff: CUTOFF,
  });
  assert.equal(mismatch.status, "ABSTAIN", JSON.stringify(mismatch.issues));
  assert.ok(mismatch.issues.includes("label_access_unverified"));

  // suppliedChain.scoreDefinitionId alone is not proof when the verified
  // manifest has no scoreDefinitionId.
  const noManifestScoreChain = clone(chain);
  delete noManifestScoreChain.manifest.scoreDefinitionId;
  noManifestScoreChain.scoreDefinitionId = SCORE_DEF;
  const noManifestScore = m.transfer.transferB4LabelsToC1({
    chain: noManifestScoreChain, labels, access: dataset.access, scope: SCOPE, cutoff: CUTOFF,
  });
  assert.equal(noManifestScore.status, "ABSTAIN", JSON.stringify(noManifestScore.issues));
  assert.ok(noManifestScore.issues.includes("score_definition_missing"));
  assert.equal(noManifestScore.scoreDefinitionId, null);
});

function makeMultiScanDataset(exp, period, scanHours, symbols) {
  const m5 = FIVE_MIN;
  const hour = HOUR;
  const base = Date.UTC(2026, 0, 1, 0, 0, 0);
  const symbolsList = symbols;
  const rsiValues = [30, 40, 45, 55, 60, 70];
  const scans = [];
  const candidates = [];
  const followups = [];
  const featureEvents = [];
  const access = [];
  const observations = [];
  const targetForHours = (decisionTime, hours) => {
    const targetTime = decisionTime + hours * hour;
    const close = Math.ceil(targetTime / m5) * m5;
    return { targetTime, open: close - m5, close };
  };
  for (let scanIndex = 0; scanIndex < scanHours.length; scanIndex += 1) {
    const scanTime = base + scanHours[scanIndex] * hour;
    const decisionTime = scanTime + 2 * 60_000;
    scans.push({
      scan_key: `${exp}:${scanTime}`, experiment_id: exp, scan_time: scanTime,
      quoted_at: scanTime + 1000, decision_time: decisionTime,
      source_code_version: "akelma-c12b-fixture", collection_period: period,
      coverage_json: JSON.stringify({ complete: true, gaps: [] }), metrics_json: null, report_json: null,
    });
    for (let symbolIndex = 0; symbolIndex < symbolsList.length; symbolIndex += 1) {
      const symbol = symbolsList[symbolIndex];
      const candidateId = `c-${scanIndex}-${symbol}`;
      const rsi = rsiValues[symbolIndex % rsiValues.length];
      const score = 65 + ((symbolIndex * 17 + scanIndex * 7) % 35);
      const closePrice = rsi > 50 ? 102 : 99;
      const regime = (symbolIndex + scanIndex) % 3;
      const breadth = regime === 0 ? 0.6 : regime === 1 ? 0.4 : 0.5;
      candidates.push({
        candidate_id: candidateId, experiment_id: exp, scan_time: scanTime, symbol,
        strategy: "champion", decision: "accepted", reject_reason: null, score, entry_price: 100,
        fee_rate: null, slippage_rate: null, volume_24h: 5000,
        btc_15m_change_pct: regime === 1 ? -1 : 1, eth_15m_change_pct: regime === 0 ? 1 : -1,
        rvol_5m: 2, rvol_15m: 2, ema21_distance_pct: 1, ema21_reference_json: null,
        vwap_distance_pct: -1, vwap_reference_json: null, market_breadth: breadth,
        data_time: scanTime, decision_time: decisionTime, missing_data_json: "[]",
        journal_snapshot_json: JSON.stringify({
          at: scanTime, candle: scanTime, strategies: ["champion"], score, rsi, adx: 25,
          macdHistogram: 0.5, atr: 2, vwap: 100, ema: [100, 100, 100, 100], trend: true,
          patterns: ["choch"], factors: ["breakout"], breadth, volume_24h: 5000,
        }),
        source_code_version: "akelma-c12b-fixture", collection_period: period,
      });
      for (const horizon of [1, 4, 24]) {
        const target = targetForHours(decisionTime, horizon);
        followups.push({
          followup_id: `${candidateId}:${horizon}h`, candidate_id: candidateId,
          experiment_id: exp, scan_time: scanTime, decision_time: decisionTime, symbol,
          strategy: "champion", horizon_hours: horizon,
          target_time: target.targetTime, target_candle_open_time: target.open,
          target_candle_close_time: target.close, entry_price: 100, status: "recorded",
          close_price: closePrice, candle_open_time: target.open, candle_close_time: target.close,
          observed_at: target.close, return_pct: closePrice - 100, missing_reason: null,
          source_code_version: "akelma-c12b-fixture", collection_period: period,
        });
        if (horizon === 4) {
          access.push({
            candidateId, horizonHours: 4, firstVerifiedAccessAt: target.close + 1000,
            verified: true, provenanceVerified: true,
            provenance: {
              source: "akelma-c12b-fixture", candidateId, horizonHours: 4,
              recordedAt: target.close + 1000, verified: true, provenanceVerified: true,
            },
            evidenceIds: [`access:${candidateId}:4`],
          });
        }
      }
      featureEvents.push({
        id: `feat-${candidateId}`, candidateId, name: "rsi",
        eventAt: scanTime - 10_000, availableAt: decisionTime - 5000, decisionTime,
        sequence: 1, sequenceVerified: true, closed: true, verified: true,
        value: rsi, unit: "index", version: "rsi-14-v1",
        origin: "akelma-c12b-fixture", provenanceVerified: true,
      });
      for (const [indicatorId, value, unit] of [["rsi", rsi, "index"], ["score", score, "point"]]) {
        const source = "web/quant.js:Quant.analyze";
        const sourceVersion = "quant.js:analyze-v1";
        const snapshotId = `quant-snap-${indicatorId}-${symbol}-${scanTime}`;
        observations.push({
          indicatorId, value, unit, timeframe: "1h", experimentId: exp,
          scanTime, symbol, collectionPeriod: period, scoreDefinitionId: SCORE_DEF,
          decisionTime, decisionTimeVerified: true,
          evidence: {
            source, sourceVersion, snapshotId, snapshotVerified: true,
            asOf: scanTime, asOfVerified: true, provenanceVerified: true, verified: true,
            provenance: { source, sourceVersion, snapshotId, asOf: scanTime, verified: true, experimentId: exp, collectionPeriod: period, symbol },
            eventTime: scanTime, verifiedAccessAt: scanTime + 1000, observedAt: scanTime + 1000,
            readyAt: scanTime + 2000, unit, timeframe: "1h", lookback: 200,
            barsAvailable: 200, closed: true, candleCloseTime: scanTime,
            oldestBarOpenTime: scanTime - 200 * hour, latestBarOpenTime: scanTime - hour,
          },
        });
      }
    }
  }
  return { scans, candidates, followups, featureEvents, access: { records: access }, observations, counts: { scans: scans.length, candidates: candidates.length, followups: followups.length } };
}

test("A00-1e gerçek A00/B4/C1.2a zincirine bağlı panel C1.2b bilimsel kanıt sayılır ve bozuk/taklit panel reddedilir", async t => {
  const m = await modules();
  const exp = "exp-akelma-c12b";
  const period = "period-akelma-c12b";
  const base = Date.UTC(2026, 0, 1, 0, 0, 0);
  const hour = HOUR;
  const cutoff = base + 200 * hour;
  const boundaries = {
    trainStartAt: base,
    validationStartAt: base + 40 * hour,
    testStartAt: base + 100 * hour,
    holdoutStartAt: base + 120 * hour,
    holdoutEndAt: base + 140 * hour,
  };
  const symbols = SYMBOLS;
  const dataset = makeMultiScanDataset(exp, period, [2, 6, 10, 14, 41, 61, 66, 86], symbols);
  const manifest = {
    ...makeManifest(dataset),
    experimentId: exp,
    collectionPeriod: period,
    cutoff,
    scanWatermark: base + 86 * hour,
    counts: { ...dataset.counts },
    scoreDefinitionId: SCORE_DEF,
    scoreOrigin: { id: "quant", verified: true },
    featureEvents: clone(dataset.featureEvents),
    sourceVersions: { ...makeManifest(dataset).sourceVersions, collector: "akelma-c12b-fixture" },
  };
  const raw = new DatabaseSync(":memory:");
  t.after(() => raw.close());
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec(fs.readFileSync(path.resolve("server/analysis-journal-d1-schema-draft.sql"), "utf8"));
  for (const table of Object.keys(TABLE_COLUMNS)) {
    const columns = TABLE_COLUMNS[table];
    const rows = dataset[table === "analysis_scans" ? "scans" : table === "analysis_candidates" ? "candidates" : "followups"];
    const statement = raw.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`);
    for (const row of rows) statement.run(...columns.map(column => row[column] ?? null));
  }
  const fake = createFakeD1(raw);
  let next = cutoff;
  const route = m.route.createAnalysisB5ExportRoute({
    db: fake.db,
    ownerId: "owner-1",
    ownerAuth: async () => ({ verified: true, owner: true, userId: "owner-1" }),
    now: () => { const value = next; next += 1000; return value; },
    activeScope: { active: true, experimentId: exp, collectionPeriod: period },
    verifyActiveScope: async scope => (scope.experimentId === exp && scope.collectionPeriod === period ? { active: true, experimentId: exp, collectionPeriod: period } : false),
    synthetic: true,
    maxLimit: 500,
  });
  const request = cursor => {
    const url = new URL("https://worker.example/analysis-export");
    url.searchParams.set("experiment_id", exp);
    url.searchParams.set("collection_period", period);
    url.searchParams.set("limit", "500");
    if (cursor) url.searchParams.set("cursor", cursor);
    return new Request(url, { method: "GET" });
  };
  const responses = [];
  let cursor = null;
  do {
    const response = await route.handle(request(cursor));
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.status, "OK");
    responses.push(body);
    cursor = body.page.nextCursor;
    if (responses.length > 100) throw new Error("page loop");
  } while (cursor);
  const pages = responses.map(response => response.page);
  const rawBytes = { bytes: responses.map(response => response.rawBytes.bytes).join("\n"), encoding: "utf8" };
  manifest.rawSha256 = sha256(rawBytes.bytes);
  const firstAudit = m.audit.auditSnapshot({
    merged: m.b2.mergeAnalysisB2ExportPages(pages), manifest, rawPages: pages,
    featureEvents: dataset.featureEvents, rawBytes,
  });
  manifest.canonicalContentSha256 = firstAudit.snapshotId;
  manifest.rawContentBinding = { verified: true, canonicalContentSha256: firstAudit.snapshotId, rawSha256: manifest.rawSha256 };
  const chain = m.trusted.verifyB5ExportChain({ responses, scope: { experimentId: exp, collectionPeriod: period }, manifest, featureEvents: dataset.featureEvents });
  assert.equal(chain.status, "OK", JSON.stringify(chain.issues));
  const panelReport = m.transfer.buildC1InformationPanelFromB4({
    chain, access: dataset.access, scope: { experimentId: exp, collectionPeriod: period, scoreDefinitionId: SCORE_DEF },
    observations: dataset.observations, boundaries, cutoff,
  });
  assert.equal(panelReport.status, "OK", JSON.stringify({ reasons: panelReport.reasons, transfer: panelReport.transfer }));
  assert.equal(panelReport.transfer.verified, true);
  assert.equal(panelReport.holdout.locked, true);
  const protocol = {
    experimentId: exp, collectionPeriod: period, scoreDefinitionId: SCORE_DEF,
    cutoff, boundaries, indicators: ["rsi"],
    folds: [{ id: "f1", startAt: base + 40 * hour, endAt: base + 90 * hour }],
    alpha: 0.2, effectThreshold: { brier: 0.002, logLoss: 0.002 },
    kappa: 10, l2: 0.001, minTrainRows: 20, minEvalRows: 10, minEvalScans: 2,
    minClassCount: 1, minFolds: 1, minTimeBlocks: 2, blockHours: 25, blockLength: 1,
    bootstrapIterations: 200, seed: 42, minValidReplicas: 100,
    synthetic: false,
  };
  const report = m.predictive.runPredictiveContribution(panelReport, protocol);
  assert.equal(report.status, "OK", JSON.stringify({ issues: report.issues, folds: report.folds }));
  assert.equal(report.synthetic, false);
  assert.equal(report.scientificEvidence, true);
  assert.equal(report.evidenceStatus, "VERIFIED_CHAIN_BOUND");
  assert.equal(report.evidenceBinding.chainVerified, undefined);
  assert.equal(report.evidenceBinding.snapshotId, panelReport.transfer.snapshotId);
  assert.equal(report.evidenceBinding.scoreDefinitionId, SCORE_DEF);
  assert.equal(report.holdout.locked, true);
  assert.equal(report.holdout.exposeRecords, false);
  assert.equal(report.readsHoldout, false);

  // Tampered panel rows are rejected even with the original evidence bundle.
  const tampered = clone(panelReport);
  const targetRow = tampered.panel.rows.find(row => row.paired === true);
  targetRow.G = targetRow.G + 1;
  const tamperedResult = m.predictive.runPredictiveContribution(tampered, protocol);
  assert.notEqual(tamperedResult.status, "OK");
  assert.equal(tamperedResult.scientificEvidence, false);
  assert.ok(tamperedResult.issues.includes("verified_chain_panel_rows_mismatch"));

  // A forged report without the raw chain bundle is rejected.
  const forged = clone(panelReport);
  delete forged.evidenceChain;
  const forgedResult = m.predictive.runPredictiveContribution(forged, protocol);
  assert.equal(forgedResult.status, "ABSTAIN");
  assert.equal(forgedResult.scientificEvidence, false);
  assert.ok(forgedResult.issues.includes("verified_chain_missing"));
});
