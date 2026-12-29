import { createHash } from "node:crypto";

export const ANALYSIS_B4_INFERENCE_VERSION = "analysis-b4-inference-v1";
export const INFERENCE_HORIZON_HOURS = 4;
export const MIN_TIME_BLOCK_HOURS = 25;
export const BOOTSTRAP_ITERATIONS = 10000;
export const LOG_LOSS_EPSILON = 1e-6;
export const MODEL_KEYS = Object.freeze(["M0", "M0-R", "M1"]);
export const COMPARISONS = Object.freeze([
  Object.freeze({ id: "M0-R_vs_M0", model: "M0-R", modelIndex: 1, baseline: "M0", baselineIndex: 0 }),
  Object.freeze({ id: "M1_vs_M0", model: "M1", modelIndex: 2, baseline: "M0", baselineIndex: 0 }),
]);
export const METRICS = Object.freeze(["brier", "logLoss"]);
export const WEIGHTINGS = Object.freeze(["record", "scanEqual"]);
const HOUR_MS = 3_600_000;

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
function timeValue(value) {
  const number = integer(value);
  if (number !== null) return number;
  if (typeof value === "string" && value.trim()) {
    const input = value.trim();
    const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(input) ? input : `${input}Z`;
    const parsed = Date.parse(zoned);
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
function protocolHash(protocol) {
  const { computedAt, ...rest } = isObject(protocol) ? protocol : {};
  return hash(rest);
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
function quantile(sorted, q) {
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function pairedRowsFrom(input) {
  const issues = [];
  if (Array.isArray(input)) return { rows: input, issues };
  if (!isObject(input)) return { rows: [], issues: ["input_missing"] };
  if (input.status !== undefined && input.status !== "OK") issues.push("frozen_scoring_not_ok");
  if (input.paired === false || input.sameDecisions === false) issues.push("unpaired_predictions");
  if (input.horizonHours !== undefined && input.horizonHours !== INFERENCE_HORIZON_HOURS) issues.push("horizon_not_4h");
  let rows = null;
  if (Array.isArray(input.pairedPredictions)) rows = input.pairedPredictions;
  else if (Array.isArray(input.predictionsByDecision)) rows = input.predictionsByDecision;
  if (!rows) issues.push("paired_predictions_missing");
  return { rows: rows ?? [], issues };
}

function parseProtocol(protocol) {
  const issues = [];
  if (!isObject(protocol)) return { issues: ["protocol_missing"], config: null };
  const rawPeriods = field(protocol, "testPeriods", "test_periods", "testWindows", "test_windows");
  const periods = [];
  if (!Array.isArray(rawPeriods) || !rawPeriods.length) {
    issues.push("test_periods_missing");
  } else {
    for (const raw of rawPeriods) {
      if (!isObject(raw)) {
        issues.push("invalid_test_periods");
        break;
      }
      const startAt = timeValue(field(raw, "startAt", "start_at", "start", "from"));
      const endAt = timeValue(field(raw, "endAt", "end_at", "end", "to"));
      if (startAt === null || endAt === null || endAt <= startAt) {
        issues.push("invalid_test_periods");
        break;
      }
      periods.push({ startAt, endAt });
    }
    periods.sort((left, right) => left.startAt - right.startAt || left.endAt - right.endAt);
    for (let index = 1; index < periods.length; index += 1) {
      if (periods[index].startAt < periods[index - 1].endAt) issues.push("overlapping_test_periods");
    }
  }
  const alpha = finite(field(protocol, "alpha"));
  if (alpha === null || !(alpha > 0) || !(alpha < 1)) issues.push("alpha_invalid");
  const minSamples = integer(field(protocol, "minSamples", "min_samples", "minSampleSize", "min_sample_size"));
  if (minSamples === null || minSamples < 1) issues.push("min_samples_invalid");
  const minBlocks = integer(field(protocol, "minBlocks", "min_blocks", "minTimeBlocks", "min_time_blocks"));
  if (minBlocks === null || minBlocks < 1) issues.push("min_blocks_invalid");
  const rawEffect = field(protocol, "effectThreshold", "effect_threshold", "minEffect", "min_effect");
  let brierEffect = null;
  let logLossEffect = null;
  if (isObject(rawEffect)) {
    brierEffect = finite(field(rawEffect, "brier", "brierScore", "brier_score"));
    logLossEffect = finite(field(rawEffect, "logLoss", "log_loss", "logloss", "loglossScore", "log_loss_score"));
  } else {
    const value = finite(rawEffect);
    brierEffect = value;
    logLossEffect = value;
  }
  if (brierEffect === null || brierEffect < 0 || logLossEffect === null || logLossEffect < 0) issues.push("effect_threshold_invalid");
  const rawBlockHours = field(protocol, "blockHours", "block_hours", "timeBlockHours", "time_block_hours");
  const blockHours = rawBlockHours === undefined ? MIN_TIME_BLOCK_HOURS : finite(rawBlockHours);
  if (blockHours === null || blockHours < MIN_TIME_BLOCK_HOURS) issues.push("invalid_block_hours");
  const blockLength = integer(field(protocol, "blockLength", "block_length", "movingBlockLength", "moving_block_length", "L"));
  if (blockLength === null || blockLength < 1) issues.push("block_length_invalid");
  const seed = integer(field(protocol, "seed", "bootstrapSeed", "bootstrap_seed"));
  if (seed === null) issues.push("seed_invalid");
  return {
    issues: unique(issues).sort(compareText),
    config: {
      alpha, minSamples, minBlocks,
      effectThreshold: { brier: brierEffect, logLoss: logLossEffect },
      periods, blockHours, blockLength, seed,
    },
  };
}

function emptyTotals() {
  return { n: 0, brier: [0, 0, 0], logLoss: [0, 0, 0] };
}
function addRecordToStats(stats, record) {
  stats.n += 1;
  for (let index = 0; index < 3; index += 1) {
    stats.brier[index] += record.brier[index];
    stats.logLoss[index] += record.logLoss[index];
  }
}
function buildSlot(index, startAt, endAt, records) {
  const totals = emptyTotals();
  const scanMap = new Map();
  for (const record of records) {
    addRecordToStats(totals, record);
    let scan = scanMap.get(record.scanKey);
    if (!scan) {
      scan = { ...emptyTotals(), key: record.scanKey };
      scanMap.set(record.scanKey, scan);
    }
    addRecordToStats(scan, record);
  }
  const scans = [...scanMap.values()].sort((left, right) => compareText(left.key, right.key));
  return { index, startAt, endAt, recordCount: records.length, scanCount: scans.length, totals, scans };
}
function slotFromTotals(totals) {
  return { n: totals.n, brier: totals.brier, logLoss: totals.logLoss };
}
function meansRecord(totals) {
  const n = totals.n;
  return {
    n,
    brier: totals.brier.map(value => (n ? value / n : null)),
    logLoss: totals.logLoss.map(value => (n ? value / n : null)),
  };
}
function meansScan(scanMap) {
  const scans = [...scanMap.values()].filter(scan => scan.n > 0);
  const count = scans.length;
  return {
    nScans: count,
    brier: [0, 1, 2].map(index => (count ? scans.reduce((sum, scan) => sum + scan.brier[index] / scan.n, 0) / count : null)),
    logLoss: [0, 1, 2].map(index => (count ? scans.reduce((sum, scan) => sum + scan.logLoss[index] / scan.n, 0) / count : null)),
  };
}
function observeAll(slots) {
  const totals = emptyTotals();
  const scanMap = new Map();
  for (const slot of slots) {
    totals.n += slot.totals.n;
    for (let index = 0; index < 3; index += 1) {
      totals.brier[index] += slot.totals.brier[index];
      totals.logLoss[index] += slot.totals.logLoss[index];
    }
    for (const scan of slot.scans) {
      let current = scanMap.get(scan.key);
      if (!current) {
        current = { ...emptyTotals(), key: scan.key };
        scanMap.set(scan.key, current);
      }
      current.n += scan.n;
      for (let index = 0; index < 3; index += 1) {
        current.brier[index] += scan.brier[index];
        current.logLoss[index] += scan.logLoss[index];
      }
    }
  }
  const recordDiffs = {};
  const scanDiffs = {};
  for (const comparison of COMPARISONS) {
    const { modelIndex, baselineIndex, id } = comparison;
    recordDiffs[id] = {
      brier: totals.n ? (totals.brier[modelIndex] - totals.brier[baselineIndex]) / totals.n : null,
      logLoss: totals.n ? (totals.logLoss[modelIndex] - totals.logLoss[baselineIndex]) / totals.n : null,
    };
    const scans = [...scanMap.values()].filter(scan => scan.n > 0);
    let brierSum = 0;
    let logLossSum = 0;
    for (const scan of scans) {
      brierSum += (scan.brier[modelIndex] - scan.brier[baselineIndex]) / scan.n;
      logLossSum += (scan.logLoss[modelIndex] - scan.logLoss[baselineIndex]) / scan.n;
    }
    scanDiffs[id] = {
      brier: scans.length ? brierSum / scans.length : null,
      logLoss: scans.length ? logLossSum / scans.length : null,
    };
  }
  return {
    recordDiffs,
    scanDiffs,
    recordMeans: meansRecord(totals),
    scanMeans: meansScan(scanMap),
  };
}

function bootstrapDistributions(slots, blockLength, iterations, seed) {
  const size = slots.length;
  const rng = createRng(seed);
  const makeBucket = () => {
    const comparisons = {};
    for (const comparison of COMPARISONS) comparisons[comparison.id] = { brier: [], logLoss: [] };
    return comparisons;
  };
  const dist = { record: makeBucket(), scanEqual: makeBucket() };
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const sample = [];
    while (sample.length < size) {
      const start = Math.floor(rng() * size);
      for (let offset = 0; offset < blockLength && sample.length < size; offset += 1) {
        sample.push((start + offset) % size);
      }
    }
    let n = 0;
    const recordBrier = [0, 0, 0];
    const recordLogLoss = [0, 0, 0];
    const scanMap = new Map();
    for (const slotIndex of sample) {
      const slot = slots[slotIndex];
      if (slot.totals.n) {
        n += slot.totals.n;
        for (let index = 0; index < 3; index += 1) {
          recordBrier[index] += slot.totals.brier[index];
          recordLogLoss[index] += slot.totals.logLoss[index];
        }
      }
      for (const scan of slot.scans) {
        let current = scanMap.get(scan.key);
        if (!current) {
          current = { ...emptyTotals(), key: scan.key };
          scanMap.set(scan.key, current);
        }
        current.n += scan.n;
        for (let index = 0; index < 3; index += 1) {
          current.brier[index] += scan.brier[index];
          current.logLoss[index] += scan.logLoss[index];
        }
      }
    }
    for (const comparison of COMPARISONS) {
      const { modelIndex, baselineIndex, id } = comparison;
      dist.record[id].brier.push(n ? (recordBrier[modelIndex] - recordBrier[baselineIndex]) / n : 0);
      dist.record[id].logLoss.push(n ? (recordLogLoss[modelIndex] - recordLogLoss[baselineIndex]) / n : 0);
    }
    let scanCount = 0;
    const scanSums = {};
    for (const comparison of COMPARISONS) scanSums[comparison.id] = { brier: 0, logLoss: 0 };
    for (const scan of scanMap.values()) {
      if (!scan.n) continue;
      scanCount += 1;
      for (const comparison of COMPARISONS) {
        const { modelIndex, baselineIndex, id } = comparison;
        scanSums[id].brier += (scan.brier[modelIndex] - scan.brier[baselineIndex]) / scan.n;
        scanSums[id].logLoss += (scan.logLoss[modelIndex] - scan.logLoss[baselineIndex]) / scan.n;
      }
    }
    for (const comparison of COMPARISONS) {
      const { id } = comparison;
      dist.scanEqual[id].brier.push(scanCount ? scanSums[id].brier / scanCount : 0);
      dist.scanEqual[id].logLoss.push(scanCount ? scanSums[id].logLoss / scanCount : 0);
    }
  }
  return dist;
}

function summarize(dist, observed, config) {
  const output = {};
  const meansFor = weighting => (weighting === "record" ? observed.recordMeans : observed.scanMeans);
  const diffsFor = weighting => (weighting === "record" ? observed.recordDiffs : observed.scanDiffs);
  for (const weighting of WEIGHTINGS) {
    const means = meansFor(weighting);
    const diffs = diffsFor(weighting);
    const tests = [];
    for (const comparison of COMPARISONS) {
      for (const metric of METRICS) {
        const values = dist[weighting][comparison.id][metric];
        const sorted = [...values].sort((left, right) => left - right);
        const lower = quantile(sorted, config.alpha / 2);
        const upper = quantile(sorted, 1 - config.alpha / 2);
        const iterations = values.length;
        let belowOrZero = 0;
        let aboveOrZero = 0;
        for (const value of values) {
          if (value <= 0) belowOrZero += 1;
          if (value >= 0) aboveOrZero += 1;
        }
        const pValue = iterations
          ? Math.min(1, 2 * Math.min((belowOrZero + 1) / (iterations + 1), (aboveOrZero + 1) / (iterations + 1)))
          : 1;
        const difference = diffs[comparison.id][metric];
        tests.push({
          comparison: comparison.id,
          model: comparison.model,
          baseline: comparison.baseline,
          metric,
          weighting,
          n: weighting === "record" ? means.n : means.nScans,
          observed: {
            baseline: means[metric][comparison.baselineIndex],
            model: means[metric][comparison.modelIndex],
            difference,
          },
          difference,
          ci: {
            lower,
            upper,
            level: 1 - config.alpha,
            method: "percentile",
          },
          pValue,
          pValueHolm: null,
          pValueBonferroni: null,
          ciExcludesZero: lower !== null && upper !== null && (lower > 0 || upper < 0),
          effectThreshold: null,
          meetsEffectThreshold: false,
          significant: false,
        });
      }
    }
    const familySize = tests.length;
    const order = tests.map((_, index) => index).sort((left, right) => tests[left].pValue - tests[right].pValue || left - right);
    let running = 0;
    const holm = new Array(familySize);
    for (let rank = 0; rank < familySize; rank += 1) {
      const index = order[rank];
      const adjusted = Math.min(1, (familySize - rank) * tests[index].pValue);
      running = Math.max(running, adjusted);
      holm[index] = running;
    }
    for (let index = 0; index < familySize; index += 1) {
      const test = tests[index];
      test.pValueHolm = holm[index];
      test.pValueBonferroni = Math.min(1, familySize * test.pValue);
      const threshold = config.effectThreshold[test.metric];
      test.effectThreshold = threshold;
      test.meetsEffectThreshold = test.difference !== null && Math.abs(test.difference) >= threshold;
      test.significant = test.pValueHolm <= config.alpha && test.pValueBonferroni <= config.alpha && test.meetsEffectThreshold;
    }
    output[weighting] = { familySize, tests };
  }
  return output;
}

function makeAbstain(issues, protocol, extra = {}) {
  const sorted = unique(issues.map(String)).sort(compareText);
  const result = {
    version: ANALYSIS_B4_INFERENCE_VERSION,
    status: "ABSTAIN",
    horizonHours: INFERENCE_HORIZON_HOURS,
    protocolHash: protocolHash(protocol),
    issues: sorted,
    reasonCodes: sorted,
    ci: null,
    pValue: null,
    results: null,
    sensitivity: null,
    bootstrap: null,
    counts: null,
    paired: true,
    sameDecisions: null,
    modelSelection: false,
    threshold: null,
    strategyChange: false,
    realOrder: false,
    canTrade: false,
    canChangePolicy: false,
    ...extra,
  };
  return deepFreeze(result);
}

export function runInference(input, protocol = {}) {
  const protocolParsed = parseProtocol(protocol);
  const inputParsed = pairedRowsFrom(input);
  const parsedIssues = [...protocolParsed.issues, ...inputParsed.issues];
  if (parsedIssues.length || !protocolParsed.config) {
    return makeAbstain(parsedIssues.length ? parsedIssues : ["protocol_missing"], protocol, {
      counts: { inputRecords: inputParsed.rows.length },
    });
  }
  const config = protocolParsed.config;
  const rows = inputParsed.rows;
  const issues = [];
  let excludedOutside = 0;
  let excludedHoldout = 0;
  const seen = new Map();
  const rawRecords = [];
  const periods = config.periods;
  const inPeriods = time => periods.some(period => time >= period.startAt && time < period.endAt);
  for (const raw of rows) {
    if (!isObject(raw)) {
      issues.push("invalid_record");
      continue;
    }
    if (raw.holdout === true || raw.isHoldout === true || raw.split === "holdout") {
      excludedHoldout += 1;
      continue;
    }
    const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
    if (decisionTime === null) {
      issues.push("decision_time_missing");
      continue;
    }
    if (!inPeriods(decisionTime)) {
      excludedOutside += 1;
      continue;
    }
    const Kraw = Array.isArray(raw.K) ? raw.K : null;
    const experimentId = text(Kraw?.[0] ?? field(raw, "experimentId", "experiment_id"));
    const scanTime = timeValue(Kraw?.[1] ?? field(raw, "scanTime", "scan_time"));
    const symbol = text(Kraw?.[2] ?? field(raw, "symbol"));
    if (!Kraw || Kraw.length !== 3 || !experimentId || scanTime === null || !symbol) {
      issues.push("identity_missing");
      continue;
    }
    if ((raw.C !== undefined && raw.C !== null) || text(field(raw, "strategy"))) {
      issues.push("not_pooled");
      continue;
    }
    if (
      raw.conflict === true || raw.mixed === true ||
      (raw.status !== undefined && raw.status !== "valid") ||
      raw.labelValid === false ||
      (raw.category !== undefined && raw.category !== null && raw.category !== "valid")
    ) {
      issues.push("conflicting_data");
      continue;
    }
    const horizon = field(raw, "horizonHours", "horizon_hours");
    if (horizon !== undefined && integer(horizon) !== INFERENCE_HORIZON_HOURS) {
      issues.push("horizon_not_4h");
      continue;
    }
    let y = null;
    const rawY = field(raw, "Y", "label");
    if (typeof rawY === "boolean") y = rawY;
    else if (rawY === "true" || rawY === "false") y = rawY === "true";
    if (y === null) {
      issues.push("label_missing");
      continue;
    }
    const pM0 = finite(field(raw, "pM0", "M0", "p_m0", "m0"));
    const pM0R = finite(field(raw, "pM0R", "M0-R", "p_m0_r", "m0R", "pM0r"));
    const pM1 = finite(field(raw, "pM1", "M1", "p_m1", "m1"));
    if ([pM0, pM0R, pM1].some(value => value === null || value < 0 || value > 1)) {
      issues.push("paired_mismatch");
      continue;
    }
    const K = [experimentId, scanTime, symbol];
    const signature = stableStringify({ K, decisionTime, y, pM0, pM0R, pM1 });
    const key = stableStringify(K);
    if (seen.has(key)) {
      issues.push(seen.get(key) === signature ? "duplicate_k" : "conflicting_k");
      continue;
    }
    seen.set(key, signature);
    const probabilities = [pM0, pM0R, pM1];
    const target = y ? 1 : 0;
    const brier = probabilities.map(probability => (probability - target) ** 2);
    const logLoss = probabilities.map(probability => {
      const clipped = Math.min(Math.max(probability, LOG_LOSS_EPSILON), 1 - LOG_LOSS_EPSILON);
      return -(target * Math.log(clipped) + (1 - target) * Math.log(1 - clipped));
    });
    rawRecords.push({
      K, decisionTime, scanKey: `${experimentId}:${scanTime}`, y, brier, logLoss,
    });
  }
  if (issues.length) {
    return makeAbstain(issues, protocol, {
      counts: {
        inputRecords: rows.length,
        eligibleRecords: rawRecords.length,
        excludedOutsideTestPeriods: excludedOutside,
        excludedHoldout,
      },
    });
  }
  if (!rawRecords.length) {
    return makeAbstain(["no_test_records"], protocol, {
      counts: { inputRecords: rows.length, eligibleRecords: 0, excludedOutsideTestPeriods: excludedOutside, excludedHoldout },
    });
  }
  const records = [...rawRecords].sort((left, right) =>
    left.decisionTime - right.decisionTime ||
    compareText(stableStringify(left.K), stableStringify(right.K)));
  const w = records.filter(record => record.y === true).length;
  const n = records.length;
  const scanCount = new Set(records.map(record => record.scanKey)).size;
  if (w === 0 || w === n) {
    return makeAbstain(["insufficient_class"], protocol, {
      counts: {
        inputRecords: rows.length,
        eligibleRecords: n,
        excludedOutsideTestPeriods: excludedOutside,
        excludedHoldout,
        positive: w,
        negative: n - w,
        scans: scanCount,
      },
    });
  }
  const anchor = Math.min(...periods.map(period => period.startAt));
  const blockMs = Math.round(config.blockHours * HOUR_MS);
  const blockMap = new Map();
  for (const record of records) {
    const index = Math.floor((record.decisionTime - anchor) / blockMs);
    if (!blockMap.has(index)) blockMap.set(index, []);
    blockMap.get(index).push(record);
  }
  const minIndex = Math.min(...blockMap.keys());
  const maxIndex = Math.max(...blockMap.keys());
  const slotCount = maxIndex - minIndex + 1;
  const slots = [];
  for (let index = minIndex; index <= maxIndex; index += 1) {
    const startAt = anchor + index * blockMs;
    const endAt = startAt + blockMs;
    const slotRecords = blockMap.get(index) ?? [];
    slots.push(buildSlot(index, startAt, endAt, slotRecords));
  }
  const nonEmptyBlocks = slots.filter(slot => slot.recordCount > 0).length;
  const blockIssues = [];
  if (n < config.minSamples) blockIssues.push("insufficient_samples");
  if (nonEmptyBlocks < config.minBlocks) blockIssues.push("insufficient_time_blocks");
  if (slotCount < 2 * config.blockLength) blockIssues.push("insufficient_time_blocks");
  if (blockIssues.length) {
    return makeAbstain(blockIssues, protocol, {
      counts: {
        inputRecords: rows.length,
        eligibleRecords: n,
        excludedOutsideTestPeriods: excludedOutside,
        excludedHoldout,
        positive: w,
        negative: n - w,
        scans: scanCount,
        timeBlocks: nonEmptyBlocks,
        blockSlots: slotCount,
        emptyBlockSlots: slotCount - nonEmptyBlocks,
      },
    });
  }
  const observed = observeAll(slots);
  const distL = bootstrapDistributions(slots, config.blockLength, BOOTSTRAP_ITERATIONS, config.seed);
  const resultsL = summarize(distL, observed, config);
  const blockLength2 = config.blockLength * 2;
  const dist2L = bootstrapDistributions(slots, blockLength2, BOOTSTRAP_ITERATIONS, config.seed);
  const results2L = summarize(dist2L, observed, config);
  const result = {
    version: ANALYSIS_B4_INFERENCE_VERSION,
    status: "OK",
    horizonHours: INFERENCE_HORIZON_HOURS,
    paired: true,
    sameDecisions: true,
    protocolHash: protocolHash(protocol),
    criteria: {
      alpha: config.alpha,
      minSamples: config.minSamples,
      minBlocks: config.minBlocks,
      effectThreshold: {
        brier: config.effectThreshold.brier,
        logLoss: config.effectThreshold.logLoss,
      },
      testPeriods: periods,
      blockHours: config.blockHours,
      blockLength: config.blockLength,
      seed: config.seed,
      bootstrapIterations: BOOTSTRAP_ITERATIONS,
    },
    counts: {
      inputRecords: rows.length,
      eligibleRecords: n,
      excludedOutsideTestPeriods: excludedOutside,
      excludedHoldout,
      positive: w,
      negative: n - w,
      scans: scanCount,
      timeBlocks: nonEmptyBlocks,
      blockSlots: slotCount,
      emptyBlockSlots: slotCount - nonEmptyBlocks,
      bootstrapIterations: BOOTSTRAP_ITERATIONS,
      sensitivityBlockLength: blockLength2,
    },
    blocks: slots.map(slot => ({
      index: slot.index,
      startAt: slot.startAt,
      endAt: slot.endAt,
      recordCount: slot.recordCount,
      scanCount: slot.scanCount,
    })),
    observed: {
      record: observed.recordMeans,
      scanEqual: observed.scanMeans,
    },
    results: resultsL,
    sensitivity: {
      L: { blockLength: config.blockLength, results: resultsL },
      "2L": { blockLength: blockLength2, results: results2L },
    },
    bootstrap: {
      iterations: BOOTSTRAP_ITERATIONS,
      seed: config.seed,
      method: "seeded-circular-moving-block",
      resamplingUnit: "real-time-block",
      blockHours: config.blockHours,
      blockLength: config.blockLength,
      blockLengths: [config.blockLength, blockLength2],
    },
    issues: [],
    reasonCodes: [],
    modelSelection: false,
    threshold: null,
    strategyChange: false,
    realOrder: false,
    canTrade: false,
    canChangePolicy: false,
    limitations: [
      "Yalnız 4h pooled K eşleştirilmiş donmuş M0/M0-R/M1 tahminleri kullanılır; eşik, strateji veya model seçimi yoktur.",
      "Test dönemleri, alpha, minimum örnek/block ve effect threshold önceden sabittir; holdout verisi okunmaz.",
      "Zaman blokları en az 25h gerçek UTC aralığıdır; tüm semboller aynı bloktadır ve gerçek zaman boşlukları sıkıştırılmaz.",
      "Moving-block bootstrap tohumlanmış 10000 tekrardır; L ve 2L duyarlılığı ayrı raporlanır; çoklu test Holm ve Bonferroni ile düzeltilir.",
      "Yetersiz, tek sınıf veya çelişkili veri ABSTAIN döner ve CI/pValue null olur. canTrade ve canChangePolicy false'tur.",
    ],
  };
  result.inferenceHash = hash(result);
  return deepFreeze(result);
}

export const runPairedInference = runInference;
export const runAnalysisB4Inference = runInference;
export const inferAnalysisB4 = runInference;
export const inferPairedEffects = runInference;
export const evaluatePairedInference = runInference;
export default runInference;
