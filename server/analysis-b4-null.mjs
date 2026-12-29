import { createHash } from "node:crypto";
import { fitBaseline, scoreFrozen } from "./analysis-b4-baseline.mjs";
import { runInference, BOOTSTRAP_ITERATIONS } from "./analysis-b4-inference.mjs";
import { classifyRegime } from "./analysis-b4-review.mjs";

export const ANALYSIS_B4_NULL_VERSION = "analysis-b4-null-v1";
export const HOUR_MS = 3_600_000;
export const SYNTHETIC_D0 = Date.UTC(2026, 0, 1);
export const SYNTHETIC_LOOKBACK_HOURS = 24;
export const DEFAULT_SYMBOLS = Object.freeze(["BTC", "ETH", "SOL", "ADA"]);
export const DEFAULT_NULL_TRIALS = 20;
export const DEFAULT_POSITIVE_TRIALS = 20;
export const DEFAULT_MIN_TRIALS = 10;
export const DEFAULT_CONFIDENCE = 0.95;
export const DEFAULT_SIMULATION = Object.freeze({
  seed: 20260401,
  experimentId: "exp-null",
  collectionPeriod: "period-null",
  symbols: DEFAULT_SYMBOLS,
  trainScans: 8,
  testScans: 8,
  scanStepHours: 26,
  warmupHours: 48,
  horizonHours: 4,
  beta: 1,
  factorVol: 0.01,
  sigma: 0.012,
  signalGamma: 0,
  labelShiftHours: 0,
  scoreScale: 0.08,
  kappa: 10,
  scoreDefinitionId: "score-v1",
  snapshotId: "snap-1",
  engine: "engine-a",
});
export const DEFAULT_INFERENCE_CONTROL = Object.freeze({
  alpha: 0.05,
  minSamples: 20,
  minBlocks: 6,
  effectThreshold: 0.005,
  blockHours: 25,
  blockLength: 2,
  seed: 20260501,
  minValidReplicas: 1000,
});

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function has(value, key) {
  return isObject(value) && Object.hasOwn(value, key);
}
function field(value, ...keys) {
  for (const key of keys) if (has(value, key) && value[key] !== undefined) return value[key];
  return undefined;
}
function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
function finite(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
function integer(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}
function unique(values) {
  return [...new Set(values.filter(value => value !== null && value !== undefined))];
}
function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, canonical(value[key])]));
  return value === undefined ? null : value;
}
function stableStringify(value) {
  return JSON.stringify(canonical(value));
}
function hash(value) {
  return createHash("sha256").update(stableStringify(value), "utf8").digest("hex");
}
function deepFreeze(value) {
  if (isObject(value) || Array.isArray(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
function createRng(seed) {
  let state = Number(seed) >>> 0;
  return function next() {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function createNormalRng(seed) {
  const next = createRng(seed);
  let spare = null;
  return function normal() {
    if (spare !== null) {
      const value = spare;
      spare = null;
      return value;
    }
    let u1 = next();
    while (u1 <= 0) u1 = next();
    const u2 = next();
    const radius = Math.sqrt(-2 * Math.log(u1));
    const angle = 2 * Math.PI * u2;
    spare = radius * Math.sin(angle);
    return radius * Math.cos(angle);
  };
}
function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

export function computeSyntheticFeature(closeSeries, decisionHourIndex, lookbackHours = SYNTHETIC_LOOKBACK_HOURS) {
  if (!Array.isArray(closeSeries)) return null;
  const pastIndex = decisionHourIndex - lookbackHours;
  if (!Number.isInteger(decisionHourIndex) || pastIndex < 0 || decisionHourIndex >= closeSeries.length) return null;
  const past = finite(closeSeries[pastIndex]);
  const now = finite(closeSeries[decisionHourIndex]);
  if (past === null || now === null || past <= 0 || now <= 0) return null;
  return Math.log(now / past);
}

function makeAbstain(issues, extra = {}) {
  const sorted = unique(issues.map(String)).sort(compareText);
  return deepFreeze({
    version: ANALYSIS_B4_NULL_VERSION,
    status: "ABSTAIN",
    synthetic: true,
    realProfitClaim: false,
    issues: sorted,
    reasonCodes: sorted,
    falsePositiveRate: null,
    detectionRate: null,
    exactBinomialUpperBound: null,
    ci: null,
    pValue: null,
    results: null,
    canTrade: false,
    canChangePolicy: false,
    ...extra,
  });
}

function resolveSimulation(options) {
  const source = isObject(options) ? options : {};
  const issues = [];
  const seed = integer(field(source, "seed") ?? DEFAULT_SIMULATION.seed);
  if (seed === null) issues.push("seed_invalid");
  const symbolsRaw = field(source, "symbols") ?? DEFAULT_SIMULATION.symbols;
  const symbols = Array.isArray(symbolsRaw) ? unique(symbolsRaw.map(text)) : [];
  if (symbols.length < 2) issues.push("symbols_invalid");
  const trainScans = integer(field(source, "trainScans", "train_scans") ?? DEFAULT_SIMULATION.trainScans);
  const testScans = integer(field(source, "testScans", "test_scans") ?? DEFAULT_SIMULATION.testScans);
  if (trainScans === null || trainScans < 1) issues.push("train_scans_invalid");
  if (testScans === null || testScans < 1) issues.push("test_scans_invalid");
  const scanStepHours = finite(field(source, "scanStepHours", "scan_step_hours") ?? DEFAULT_SIMULATION.scanStepHours);
  if (scanStepHours === null || scanStepHours <= 0) issues.push("scan_step_invalid");
  const warmupHours = integer(field(source, "warmupHours", "warmup_hours") ?? DEFAULT_SIMULATION.warmupHours);
  if (warmupHours === null || warmupHours < SYNTHETIC_LOOKBACK_HOURS) issues.push("warmup_invalid");
  const horizonHours = integer(field(source, "horizonHours", "horizon_hours") ?? DEFAULT_SIMULATION.horizonHours);
  if (horizonHours !== 4) issues.push("horizon_not_4h");
  const factorVol = finite(field(source, "factorVol", "factor_vol") ?? DEFAULT_SIMULATION.factorVol);
  const sigma = finite(field(source, "sigma") ?? DEFAULT_SIMULATION.sigma);
  if (factorVol === null || factorVol < 0) issues.push("factor_vol_invalid");
  if (sigma === null || sigma <= 0) issues.push("sigma_invalid");
  const signalGamma = finite(field(source, "signalGamma", "signal_gamma") ?? DEFAULT_SIMULATION.signalGamma);
  if (signalGamma === null || signalGamma < 0) issues.push("signal_gamma_invalid");
  const rawLabelShift = finite(field(source, "labelShiftHours", "label_shift_hours") ?? DEFAULT_SIMULATION.labelShiftHours);
  if (rawLabelShift === null || rawLabelShift < 0) issues.push("label_shift_invalid");
  else if (rawLabelShift !== 0 && rawLabelShift <= 24) issues.push("label_shift_not_gt_24h");
  const scoreScale = finite(field(source, "scoreScale", "score_scale") ?? DEFAULT_SIMULATION.scoreScale);
  if (scoreScale === null || scoreScale <= 0) issues.push("score_scale_invalid");
  const rawBeta = field(source, "beta") ?? DEFAULT_SIMULATION.beta;
  let betas;
  if (Array.isArray(rawBeta)) {
    betas = rawBeta.map(finite);
    if (betas.length !== symbols.length || betas.some(value => value === null)) issues.push("beta_invalid");
  } else {
    const beta = finite(rawBeta);
    if (beta === null) issues.push("beta_invalid");
    else betas = symbols.map(() => beta);
  }
  const experimentId = text(field(source, "experimentId", "experiment_id") ?? DEFAULT_SIMULATION.experimentId);
  const collectionPeriod = text(field(source, "collectionPeriod", "collection_period") ?? DEFAULT_SIMULATION.collectionPeriod);
  const scoreDefinitionId = text(field(source, "scoreDefinitionId", "score_definition_id") ?? DEFAULT_SIMULATION.scoreDefinitionId);
  const snapshotId = text(field(source, "snapshotId", "snapshot_id") ?? DEFAULT_SIMULATION.snapshotId);
  const engine = text(field(source, "engine") ?? DEFAULT_SIMULATION.engine);
  const kappa = finite(field(source, "kappa") ?? DEFAULT_SIMULATION.kappa);
  if (!experimentId) issues.push("experiment_id_missing");
  if (!collectionPeriod) issues.push("collection_period_missing");
  if (!scoreDefinitionId) issues.push("score_definition_missing");
  if (!snapshotId) issues.push("snapshot_id_missing");
  if (!engine) issues.push("engine_missing");
  if (kappa === null || kappa <= 0) issues.push("kappa_invalid");
  return {
    issues: unique(issues).sort(compareText),
    config: {
      seed, symbols, trainScans, testScans, scanStepHours, warmupHours, horizonHours,
      factorVol, sigma, signalGamma, labelShiftHours: rawLabelShift, scoreScale,
      betas, experimentId, collectionPeriod, scoreDefinitionId, snapshotId, engine, kappa,
    },
  };
}

export function simulateSyntheticMarket(options = {}) {
  const resolved = resolveSimulation(options);
  if (resolved.issues.length) return makeAbstain(resolved.issues);
  const config = resolved.config;
  const {
    seed, symbols, trainScans, testScans, scanStepHours, warmupHours, horizonHours,
    factorVol, sigma, signalGamma, labelShiftHours, scoreScale, betas,
    experimentId, collectionPeriod, scoreDefinitionId, snapshotId, engine,
  } = config;
  const normal = createNormalRng(seed);
  const startMs = SYNTHETIC_D0;
  const trainDecisionTimes = [];
  for (let index = 0; index < trainScans; index += 1) {
    trainDecisionTimes.push(startMs + (warmupHours + index * scanStepHours) * HOUR_MS);
  }
  const lastTrainDecision = trainDecisionTimes[trainDecisionTimes.length - 1];
  const gapHours = Math.max(scanStepHours, labelShiftHours + horizonHours + scanStepHours);
  const firstTestDecision = lastTrainDecision + gapHours * HOUR_MS;
  const testDecisionTimes = [];
  for (let index = 0; index < testScans; index += 1) {
    testDecisionTimes.push(firstTestDecision + index * scanStepHours * HOUR_MS);
  }
  const lastTestDecision = testDecisionTimes[testDecisionTimes.length - 1];
  const totalHours = Math.ceil((lastTestDecision - startMs) / HOUR_MS) + labelShiftHours + horizonHours + 2;
  const closes = {};
  const returns = {};
  const syntheticFactor = [];
  for (const symbol of symbols) {
    closes[symbol] = new Array(totalHours + 1).fill(100);
    returns[symbol] = new Array(totalHours + 1).fill(0);
  }
  for (let hour = 1; hour <= totalHours; hour += 1) {
    const factor = factorVol * normal();
    syntheticFactor.push(factor);
    for (let index = 0; index < symbols.length; index += 1) {
      const symbol = symbols[index];
      let drift = 0;
      if (signalGamma > 0 && hour - 1 - SYNTHETIC_LOOKBACK_HOURS >= 0) {
        const pastMomentum = clamp(Math.log(closes[symbol][hour - 1] / closes[symbol][hour - 1 - SYNTHETIC_LOOKBACK_HOURS]), -0.25, 0.25);
        drift = signalGamma * pastMomentum / SYNTHETIC_LOOKBACK_HOURS;
      }
      const shock = sigma * normal();
      const logReturn = betas[index] * factor + shock + drift;
      returns[symbol][hour] = logReturn;
      closes[symbol][hour] = closes[symbol][hour - 1] * Math.exp(logReturn);
    }
  }
  const asOf = startMs - HOUR_MS;
  const buildRecords = (times, split) => {
    const rows = [];
    for (let scanIndex = 0; scanIndex < times.length; scanIndex += 1) {
      const decisionTime = times[scanIndex];
      const hourIndex = Math.round((decisionTime - startMs) / HOUR_MS);
      const endAt = decisionTime + (labelShiftHours + horizonHours) * HOUR_MS;
      const availableAt = endAt + 1000;
      const featureHourIndex = hourIndex - 1;
      const symbolFeatures = symbols.map(symbol => computeSyntheticFeature(closes[symbol], featureHourIndex));
      const breadth = symbolFeatures.filter(value => value !== null && value > 0).length / symbols.length * 100;
      const btcReturn = Math.log(closes[symbols[0]][featureHourIndex] / closes[symbols[0]][featureHourIndex - 1]) * 100;
      const ethReturn = Math.log(closes[symbols[1]][featureHourIndex] / closes[symbols[1]][featureHourIndex - 1]) * 100;
      const regime = classifyRegime(btcReturn, ethReturn, breadth, true);
      for (let index = 0; index < symbols.length; index += 1) {
        const symbol = symbols[index];
        const momentum = symbolFeatures[index];
        if (momentum === null) continue;
        const score = clamp(50 + (momentum / scoreScale) * 50, 0, 100);
        const labelStartHour = hourIndex + labelShiftHours;
        const labelEndHour = labelStartHour + horizonHours;
        const grossLogReturn = Math.log(closes[symbol][labelEndHour] / closes[symbol][labelStartHour]);
        const gross = grossLogReturn * 100;
        const Y = gross > 0;
        rows.push({
          K: [experimentId, decisionTime, symbol],
          C: null,
          experimentId,
          collectionPeriod,
          scanTime: decisionTime,
          symbol,
          strategy: null,
          horizonHours,
          decisionTime,
          endAt,
          availableAt,
          Y,
          G: gross,
          status: "valid",
          labelValid: true,
          modelFitEligible: true,
          scoreDefinitionId,
          asOf,
          engine,
          snapshotId,
          featureEventAt: decisionTime - 2 * HOUR_MS,
          featureAvailableAt: decisionTime - HOUR_MS,
          scoreDefinitionVerified: true,
          asOfVerified: true,
          featureVerified: true,
          snapshotVerified: true,
          score,
          regime,
          momentum24h: momentum,
          split,
        });
      }
    }
    return rows;
  };
  const trainRecords = buildRecords(trainDecisionTimes, "train");
  const testRecords = buildRecords(testDecisionTimes, "test");
  const testPeriod = { startAt: firstTestDecision, endAt: lastTestDecision + HOUR_MS };
  const closedCandles = totalHours;
  const result = {
    version: ANALYSIS_B4_NULL_VERSION,
    status: "OK",
    synthetic: true,
    realProfitClaim: false,
    seed,
    config,
    timeline: {
      startAt: startMs,
      warmupHours,
      totalHours,
      closedCandles,
      trainDecisionTimes,
      testDecisionTimes,
      testPeriod,
      lastTrainDecision,
      firstTestDecision,
    },
    closes,
    returns,
    syntheticFactor,
    trainRecords,
    testRecords,
    records: [...trainRecords, ...testRecords],
    counts: {
      trainRecords: trainRecords.length,
      testRecords: testRecords.length,
      symbols: symbols.length,
      trainScans,
      testScans,
      closedCandles,
    },
    canTrade: false,
    canChangePolicy: false,
    modelSelection: false,
    threshold: null,
    strategyChange: false,
    realOrder: false,
    limitations: [
      "Bu veri tamamen sentetiktir; beta*F ortak piyasa faktörü ve sigma*epsilon bağımsız simetrik sıfır ortalamalı gelecek şoklarıdır.",
      "Feature yalnız karar anındaki kapanmış mumlardan üretilir; ileri etiket kapanmış mumlardan yeniden hesaplanır ve gelecek feature'a sızmaz.",
      "Aynı zaman bloğundaki tüm semboller birlikte hareket eder; sentetik başarı gerçek kazanç kanıtı değildir.",
      "canTrade ve canChangePolicy false'tur; canlı sistem, D1, portföy veya gerçek emir yoktur.",
    ],
  };
  result.datasetHash = hash({
    version: result.version,
    seed,
    config,
    trainRecords,
    testRecords,
    closes,
  });
  return deepFreeze(result);
}

function resolveControlOptions(mode, options) {
  const source = isObject(options) ? options : {};
  const issues = [];
  const trials = integer(field(source, "trials") ?? (mode === "positive" ? DEFAULT_POSITIVE_TRIALS : DEFAULT_NULL_TRIALS));
  const minTrials = integer(field(source, "minTrials", "min_trials") ?? DEFAULT_MIN_TRIALS);
  if (trials === null || trials < 1) issues.push("trials_invalid");
  if (minTrials === null || minTrials < 1) issues.push("min_trials_invalid");
  const confidence = finite(field(source, "confidence") ?? DEFAULT_CONFIDENCE);
  if (confidence === null || !(confidence > 0) || !(confidence < 1)) issues.push("confidence_invalid");
  const baseSeed = integer(field(source, "seed", "baseSeed", "base_seed") ?? DEFAULT_SIMULATION.seed);
  if (baseSeed === null) issues.push("seed_invalid");
  const inferenceOverrides = isObject(source.inferenceProtocol) ? source.inferenceProtocol : isObject(source.inference) ? source.inference : {};
  const alpha = finite(field(inferenceOverrides, "alpha") ?? DEFAULT_INFERENCE_CONTROL.alpha);
  if (alpha === null || !(alpha > 0) || !(alpha < 1)) issues.push("alpha_invalid");
  const simulationOverrides = isObject(source.simulation) ? source.simulation : {};
  const mergedSimulation = {};
  for (const key of [
    "experimentId", "collectionPeriod", "symbols", "trainScans", "testScans", "scanStepHours",
    "warmupHours", "factorVol", "sigma", "beta", "scoreScale", "kappa",
  ]) {
    const value = field(simulationOverrides, key) ?? field(source, key);
    if (value !== undefined) mergedSimulation[key] = value;
  }
  if (mode === "positive") {
    const signalGamma = finite(field(source, "signalGamma", "signal_gamma") ?? field(simulationOverrides, "signalGamma", "signal_gamma") ?? 1.5);
    if (signalGamma === null || signalGamma <= 0) issues.push("positive_signal_invalid");
    mergedSimulation.signalGamma = signalGamma;
    mergedSimulation.labelShiftHours = 0;
  } else if (mode === "negative") {
    const labelShiftHours = finite(field(source, "labelShiftHours", "label_shift_hours") ?? field(simulationOverrides, "labelShiftHours", "label_shift_hours") ?? 26);
    if (labelShiftHours === null || labelShiftHours <= 24) issues.push("label_shift_not_gt_24h");
    mergedSimulation.signalGamma = 0;
    mergedSimulation.labelShiftHours = labelShiftHours;
  } else {
    mergedSimulation.signalGamma = 0;
    mergedSimulation.labelShiftHours = 0;
  }
  return {
    issues: unique(issues).sort(compareText),
    options: { trials, minTrials, confidence, baseSeed, alpha, simulationOverrides: mergedSimulation, inferenceOverrides },
  };
}

function buildInferenceProtocol(simulation, overrides, alpha) {
  return {
    testPeriods: [{ startAt: simulation.timeline.testPeriod.startAt, endAt: simulation.timeline.testPeriod.endAt }],
    alpha,
    minSamples: finite(field(overrides, "minSamples", "min_samples")) ?? DEFAULT_INFERENCE_CONTROL.minSamples,
    minBlocks: integer(field(overrides, "minBlocks", "min_blocks")) ?? DEFAULT_INFERENCE_CONTROL.minBlocks,
    effectThreshold: finite(field(overrides, "effectThreshold", "effect_threshold")) ?? DEFAULT_INFERENCE_CONTROL.effectThreshold,
    blockHours: finite(field(overrides, "blockHours", "block_hours")) ?? DEFAULT_INFERENCE_CONTROL.blockHours,
    blockLength: integer(field(overrides, "blockLength", "block_length")) ?? DEFAULT_INFERENCE_CONTROL.blockLength,
    seed: integer(field(overrides, "seed", "bootstrapSeed", "bootstrap_seed")) ?? DEFAULT_INFERENCE_CONTROL.seed,
    minValidReplicas: integer(field(overrides, "minValidReplicas", "min_valid_replicas")) ?? DEFAULT_INFERENCE_CONTROL.minValidReplicas,
  };
}

function runSyntheticPipeline(simulation, options, alpha) {
  const config = simulation.config;
  const spec = {
    kappa: config.kappa,
    scoreDefinitionId: config.scoreDefinitionId,
    snapshotId: config.snapshotId,
    asOf: SYNTHETIC_D0 - HOUR_MS,
    engine: config.engine,
    scope: { experimentId: config.experimentId, collectionPeriod: config.collectionPeriod },
  };
  const model = fitBaseline(simulation.trainRecords, spec);
  if (model.status !== "OK") {
    return { status: "ABSTAIN", stage: "baseline", issues: model.issues, inference: null };
  }
  const scored = scoreFrozen(model, simulation.testRecords);
  if (scored.status !== "OK") {
    return { status: "ABSTAIN", stage: "scoring", issues: scored.issues, modelHash: model.modelHash, inference: null };
  }
  const protocol = buildInferenceProtocol(simulation, options, alpha);
  const inference = runInference(scored, protocol);
  if (inference.status !== "OK") {
    return { status: "ABSTAIN", stage: "inference", issues: inference.issues, modelHash: model.modelHash, inference: null };
  }
  return { status: "OK", stage: "complete", issues: [], modelHash: model.modelHash, scoredHash: scored.modelHash, inference };
}

function familyTests(inference) {
  return [...inference.results.record.tests, ...inference.results.scanEqual.tests];
}

function familyFalsePositive(inference, mode) {
  const significant = familyTests(inference).filter(test => test.significant === true &&
    !(mode === "positive" && test.comparison === "M1_vs_M0"));
  return {
    falsePositive: significant.length > 0,
    significant: significant.map(test => `${test.weighting}:${test.comparison}:${test.metric}`),
  };
}

function positiveDetected(inference) {
  const targets = familyTests(inference).filter(test => test.comparison === "M1_vs_M0");
  const detected = targets.length > 0 && targets.every(test => test.significant === true);
  return {
    detected,
    significant: targets.filter(test => test.significant === true).map(test => `${test.weighting}:${test.comparison}:${test.metric}`),
  };
}

function logGamma(value) {
  const coefficients = [
    76.18009172947146, -86.50532032941677, 24.01409824083091,
    -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5,
  ];
  let x = value;
  let y = value;
  let temp = x + 5.5;
  temp -= (x + 0.5) * Math.log(temp);
  let series = 1.000000000190015;
  for (let index = 0; index < coefficients.length; index += 1) {
    y += 1;
    series += coefficients[index] / y;
  }
  return -temp + Math.log(2.5066282746310005 * series / x);
}
function logChoose(n, k) {
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}
function binomialCdf(k, n, p) {
  if (p <= 0) return 1;
  if (p >= 1) return k >= n ? 1 : 0;
  let sum = 0;
  const logP = Math.log(p);
  const logOneMinusP = Math.log(1 - p);
  for (let index = 0; index <= k; index += 1) {
    sum += Math.exp(logChoose(n, index) + index * logP + (n - index) * logOneMinusP);
  }
  return Math.min(1, sum);
}

export function exactBinomialUpperBound(successes, trials, confidence = DEFAULT_CONFIDENCE) {
  const k = integer(successes);
  const n = integer(trials);
  const conf = finite(confidence);
  if (k === null || n === null || conf === null || k < 0 || n < 1 || k > n || !(conf > 0) || !(conf < 1)) return null;
  if (k === n) return 1;
  const alpha = 1 - conf;
  let low = 0;
  let high = 1;
  for (let iteration = 0; iteration < 120; iteration += 1) {
    const mid = (low + high) / 2;
    if (binomialCdf(k, n, mid) > alpha) low = mid;
    else high = mid;
  }
  return high;
}
export const binomialUpperBound = exactBinomialUpperBound;

function runControl(mode, options) {
  const resolved = resolveControlOptions(mode, options);
  if (resolved.issues.length) return makeAbstain(resolved.issues);
  const settings = resolved.options;
  if (settings.trials < settings.minTrials) {
    return makeAbstain(["insufficient_trials"], {
      counts: { trials: settings.trials, minTrials: settings.minTrials, validTrials: 0, abstainedTrials: 0 },
    });
  }
  const trialResults = [];
  let validTrials = 0;
  let abstainedTrials = 0;
  let falsePositiveTrials = 0;
  let detectedTrials = 0;
  for (let trial = 0; trial < settings.trials; trial += 1) {
    const trialSeed = settings.baseSeed + trial;
    const simulation = simulateSyntheticMarket({
      ...settings.simulationOverrides,
      seed: trialSeed,
    });
    if (simulation.status !== "OK") {
      abstainedTrials += 1;
      trialResults.push({ trial, seed: trialSeed, status: "ABSTAIN", stage: "simulation", issues: simulation.issues });
      continue;
    }
    const pipeline = runSyntheticPipeline(simulation, settings.inferenceOverrides, settings.alpha);
    if (pipeline.status !== "OK") {
      abstainedTrials += 1;
      trialResults.push({ trial, seed: trialSeed, status: "ABSTAIN", stage: pipeline.stage, issues: pipeline.issues });
      continue;
    }
    validTrials += 1;
    const falsePositive = familyFalsePositive(pipeline.inference, mode);
    const detected = positiveDetected(pipeline.inference);
    if (falsePositive.falsePositive) falsePositiveTrials += 1;
    if (detected.detected) detectedTrials += 1;
    trialResults.push({
      trial,
      seed: trialSeed,
      status: "OK",
      modelHash: pipeline.modelHash,
      inferenceHash: pipeline.inference.inferenceHash,
      falsePositive: falsePositive.falsePositive,
      significantFalsePositiveTests: falsePositive.significant,
      detected: detected.detected,
      significantPositiveTests: detected.significant,
    });
  }
  if (validTrials < settings.minTrials) {
    return makeAbstain(["insufficient_valid_trials"], {
      counts: {
        trials: settings.trials,
        minTrials: settings.minTrials,
        validTrials,
        abstainedTrials,
        falsePositiveTrials,
        detectedTrials,
      },
    });
  }
  const falsePositiveRate = falsePositiveTrials / validTrials;
  const detectionRate = detectedTrials / validTrials;
  const upperBound = exactBinomialUpperBound(falsePositiveTrials, validTrials, settings.confidence);
  const result = {
    version: ANALYSIS_B4_NULL_VERSION,
    status: "OK",
    mode,
    synthetic: true,
    realProfitClaim: false,
    seed: settings.baseSeed,
    criteria: {
      trials: settings.trials,
      minTrials: settings.minTrials,
      confidence: settings.confidence,
      alpha: settings.alpha,
      simulation: settings.simulationOverrides,
      inference: buildInferenceProtocol({ timeline: { testPeriod: { startAt: 0, endAt: 1 } } }, settings.inferenceOverrides, settings.alpha),
    },
    counts: {
      trials: settings.trials,
      validTrials,
      abstainedTrials,
      falsePositiveTrials,
      detectedTrials,
      familySize: 8,
      bootstrapIterations: BOOTSTRAP_ITERATIONS,
    },
    falsePositiveRate,
    falsePositiveFamilyRate: falsePositiveRate,
    detectionRate,
    exactBinomialUpperBound: {
      value: upperBound,
      successes: falsePositiveTrials,
      trials: validTrials,
      confidence: settings.confidence,
      alpha: 1 - settings.confidence,
      sided: "upper",
      method: "exact-binomial-clopper-pearson",
    },
    results: trialResults,
    canTrade: false,
    canChangePolicy: false,
    modelSelection: false,
    threshold: null,
    strategyChange: false,
    realOrder: false,
    limitations: [
      "Bu kontrol tamamen offline sentetik simülasyondur; sentetik başarı veya düşük yanlış pozitif oranı gerçek kazanç kanıtı değildir.",
      "Sentetik getiriler ortak piyasa faktörü beta*F ve bağımsız simetrik sıfır ortalamalı şoklar sigma*epsilon içerir; aynı zaman bloğundaki tüm semboller birlikte ele alınır.",
      "Feature yalnız geçmiş kapanmış mumlardan üretilir; ileri etiket kapanmış mumlardan hesaplanır ve gelecek feature'a sızmaz.",
      "Yetersiz deneme, geçerli deneme veya kanıt durumunda sonuç ABSTAIN olur; exact binomial tek taraflı üst sınır yalnız ampirik aile yanlış pozitif oranını sınırlar.",
      "Holdout, canlı sistem, D1, portföy ve gerçek emir yoktur; canTrade ve canChangePolicy false'tur.",
    ],
  };
  result.controlHash = hash(result);
  return deepFreeze(result);
}

export function runNullControl(options = {}) {
  return runControl("null", options);
}
export function runNegativeControl(options = {}) {
  return runControl("negative", options);
}
export function runPositiveControl(options = {}) {
  return runControl("positive", options);
}
export const simulateMarket = simulateSyntheticMarket;
export const simulateNullDataset = simulateSyntheticMarket;
export const runSyntheticControl = runControl;
export default runNullControl;
