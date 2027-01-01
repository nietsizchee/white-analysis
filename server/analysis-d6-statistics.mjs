import { createHash } from "node:crypto";
import {
  C7_1_CHAMPION_ID,
  C7_1_CONTRACT_EXECUTION,
  C7_1_LEDGER_IDS,
} from "./analysis-c7-1-equal-capital-tournament.mjs";

export const ANALYSIS_D6_STATISTICS_VERSION = "analysis-d6-statistics-v1";
export const D6_BOOTSTRAP_ITERATIONS = 100_000;
export const D6_MIN_VALID_REPLICAS = 99_000;
export const D6_MIN_LONG_BLOCKS = 30;
export const D6_BLOCK_HOURS = 25;
export const D6_BLOCK_LENGTHS = Object.freeze([4, 8]);
export const D6_FAMILY_ALPHA = 0.05;
export const D6_C7_TEST_FAMILY = Object.freeze(C7_1_LEDGER_IDS
  .filter(id => id !== C7_1_CHAMPION_ID)
  .flatMap(candidateId => D6_BLOCK_LENGTHS.map(blockLength => Object.freeze({
    id: `${candidateId}:L${blockLength}`,
    candidateId,
    blockLength,
  }))));
export const D6_C6_TEST_FAMILY = Object.freeze(
  ["technical_only", "technical_plus_fundamental"]
    .flatMap(featureSet => ["validation", "independent_test"]
      .flatMap(split => [1, 2].map(costMultiple => Object.freeze({
        id: `${featureSet}:${split}:cost${costMultiple}x`,
        featureSet,
        split,
        costMultiple,
      })))),
);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function finite(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function quantile(sorted, probability) {
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * probability;
  const low = Math.floor(index);
  const high = Math.ceil(index);
  return low === high ? sorted[low] : sorted[low] + (sorted[high] - sorted[low]) * (index - low);
}

export function meanOccurrenceWeighted(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const numbers = values.map(value => finite(isObject(value) ? value.value : value));
  if (numbers.some(value => value === null)) return null;
  return numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
}

export function runD6MovingBlockBootstrap(occurrences, {
  blockLength,
  iterations = D6_BOOTSTRAP_ITERATIONS,
  seed = 20270101,
  effectThreshold = 0.0002,
  minValidReplicas = D6_MIN_VALID_REPLICAS,
} = {}) {
  const values = Array.isArray(occurrences)
    ? occurrences.map(item => finite(isObject(item) ? item.value : item))
    : [];
  const validConfig = Number.isSafeInteger(blockLength) && blockLength > 0
    && D6_BLOCK_LENGTHS.includes(blockLength)
    && iterations === D6_BOOTSTRAP_ITERATIONS
    && Number.isSafeInteger(seed) && seed >= 0
    && finite(effectThreshold) !== null && effectThreshold >= 0
    && minValidReplicas === D6_MIN_VALID_REPLICAS;
  const base = {
    version: ANALYSIS_D6_STATISTICS_VERSION,
    blockLength: Number.isSafeInteger(blockLength) ? blockLength : null,
    iterations,
    validReplicas: 0,
    invalidReplicas: D6_BOOTSTRAP_ITERATIONS,
    pValue: null,
    lowerBound95: null,
    observedDifference: meanOccurrenceWeighted(occurrences),
    valid: false,
    status: "ABSTAIN",
  };
  if (!validConfig || values.length < D6_MIN_LONG_BLOCKS || values.some(value => value === null)) {
    return Object.freeze({ ...base, reason: "insufficient_or_invalid_independent_blocks" });
  }
  const observed = meanOccurrenceWeighted(occurrences);
  if (values.every(value => value === values[0])) {
    return Object.freeze({ ...base, observedDifference: observed, reason: "zero_variance" });
  }
  const variance = values.reduce((sum, value) => sum + (value - observed) ** 2, 0) / values.length;
  if (!(variance > 0)) return Object.freeze({ ...base, observedDifference: observed, reason: "zero_variance" });
  const effectiveLength = Math.min(blockLength, values.length);
  const windows = Array.from({ length: values.length - effectiveLength + 1 }, (_, start) =>
    values.slice(start, start + effectiveLength));
  const next = createRng(seed);
  const replicas = [];
  let extreme = 0;
  for (let iteration = 0; iteration < D6_BOOTSTRAP_ITERATIONS; iteration += 1) {
    const sample = [];
    while (sample.length < values.length) {
      const window = windows[Math.floor(next() * windows.length)];
      for (const value of window) {
        if (sample.length === values.length) break;
        sample.push(value);
      }
    }
    const replica = sample.reduce((sum, value) => sum + value, 0) / sample.length;
    if (!Number.isFinite(replica)) continue;
    replicas.push(replica);
    if (replica - observed >= observed - effectThreshold) extreme += 1;
  }
  replicas.sort((left, right) => left - right);
  const validReplicas = replicas.length;
  const invalidReplicas = D6_BOOTSTRAP_ITERATIONS - validReplicas;
  if (validReplicas < D6_MIN_VALID_REPLICAS || validReplicas < minValidReplicas) {
    return Object.freeze({
      ...base, observedDifference: observed, validReplicas, invalidReplicas,
      reason: "valid_replica_floor_not_met",
    });
  }
  return Object.freeze({
    ...base,
    valid: true,
    status: "OK",
    reason: null,
    observedDifference: observed,
    validReplicas,
    invalidReplicas,
    pValue: (extreme + 1) / (validReplicas + 1),
    lowerBound95: quantile(replicas, 0.05),
    lowerBoundBonferroni: quantile(replicas, D6_FAMILY_ALPHA / D6_C7_TEST_FAMILY.length),
    occurrenceCount: occurrences.length,
    occurrenceIds: occurrences.map((item, index) => isObject(item) ? item.occurrenceId ?? index : index),
    effectiveBlockLength: effectiveLength,
    windowCount: windows.length,
    seed,
    effectThreshold,
  });
}

export function adjustD6PValues(records, alpha = 0.05, familySize = records?.length) {
  if (!Array.isArray(records) || !(alpha > 0 && alpha < 1) ||
      !Number.isSafeInteger(familySize) || familySize < records.length) return null;
  const ordered = records.map((record, index) => ({
    index,
    p: finite(record?.pValue),
  })).filter(item => item.p !== null).sort((left, right) => left.p - right.p || left.index - right.index);
  let running = 0;
  const adjusted = new Array(records.length).fill(null);
  for (let rank = 0; rank < ordered.length; rank += 1) {
    const value = Math.min(1, (familySize - rank) * ordered[rank].p);
    running = Math.max(running, value);
    adjusted[ordered[rank].index] = {
      pValueHolm: running,
      pValueBonferroni: Math.min(1, familySize * ordered[rank].p),
      alphaHolm: alpha / (familySize - rank),
    };
  }

  return adjusted;
}

export const D6_MARK_MAX_AGE_MS = C7_1_CONTRACT_EXECUTION.quoteMaxAgeMs;

export function estimateD6Power({ blocks, effect, standardDeviation, alpha = 0.05 } = {}) {
  if (!Number.isSafeInteger(blocks) || blocks < D6_MIN_LONG_BLOCKS ||
      finite(effect) === null || effect <= 0 ||
      finite(standardDeviation) === null || standardDeviation <= 0 ||
      finite(alpha) === null || alpha <= 0 || alpha >= 1) {
    return Object.freeze({ status: "ABSTAIN", power: null, requiredBlocks: null, reason: "power_inputs_invalid_or_zero_variance" });
  }
  const z = probability => inverseNormal(1 - probability);
  const requiredBlocks = Math.ceil(((z(alpha) + z(0.2)) * standardDeviation / effect) ** 2);
  const power = normalCdf(effect * Math.sqrt(blocks) / standardDeviation - z(alpha));
  return Object.freeze({
    status: Number.isFinite(power) ? "OK" : "ABSTAIN",
    power: Number.isFinite(power) ? power : null,
    requiredBlocks: Number.isSafeInteger(requiredBlocks) ? requiredBlocks : null,
    targetPower: 0.8,
    plannedBlocks: blocks,
    meetsTarget: Number.isFinite(power) && power >= 0.8,
  });
}

function normalCdf(value) {
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return 0.5 * (1 + sign * erf);
}

function inverseNormal(probability) {
  const a = [-39.6968302866538, 220.946098424521, -275.928510446969, 138.357751867269, -30.6647980661472, 2.50662827745924];
  const b = [-54.4760987982241, 161.585836858041, -155.698979859887, 66.8013118877197, -13.2806815528857];
  const c = [-0.00778489400243029, -0.322396458041136, -2.40075827716184, -2.54973253934373, 4.37466414146497, 2.93816398269878];
  const d = [0.00778469570904146, 0.32246712907004, 2.445134137143, 3.75440866190742];
  if (probability <= 0 || probability >= 1) return NaN;
  if (probability < 0.02425) {
    const q = Math.sqrt(-2 * Math.log(probability));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (probability > 1 - 0.02425) return -inverseNormal(1 - probability);
  const q = probability - 0.5;
  const r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
    (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

export function hashD6Statistics(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
