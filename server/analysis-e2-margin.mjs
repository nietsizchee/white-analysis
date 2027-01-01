import {
  D4_FIXED_POLICY,
  d4Mul,
  formatD4Decimal,
  parseD4Decimal,
} from "./analysis-d4-lots.mjs";

export const ANALYSIS_E2_MARGIN_VERSION = "analysis-e2-margin-v1";

export const E2_MARGIN_POLICY = Object.freeze({
  initialCapitalUsdtExact: D4_FIXED_POLICY.initialCapitalUsdt,
  maxOrderCostIncludingFeesUsdtExact: D4_FIXED_POLICY.maxBuyCostUsdt,
  maxOpenPositions: D4_FIXED_POLICY.maxPositions,
  minimumVolume24hUsdtExact: D4_FIXED_POLICY.minVolume24hUsdt,
  minLeverage: 1,
  maxLeverage: 20,
  marginMode: "ISOLATED",
  autoAddMargin: false,
  crossMargin: false,
  canTrade: false,
  canPromote: false,
  realC7Status: "UNKNOWN/ABSTAIN",
  exchangeCompatibility: "UNKNOWN",
});

const SYNTHETIC_SOURCE = "synthetic_fixture";
const MAX_RATE = parseD4Decimal("1");

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validNonnegative(value) {
  const parsed = parseD4Decimal(value);
  return parsed !== null && parsed >= 0n;
}

function validPositive(value) {
  const parsed = parseD4Decimal(value);
  return parsed !== null && parsed > 0n;
}

export function validateE2MarginRules(rules) {
  if (!isRecord(rules) ||
      rules.version !== ANALYSIS_E2_MARGIN_VERSION ||
      rules.modelStatus !== "MODEL_ONLY" ||
      rules.sourceKind !== SYNTHETIC_SOURCE ||
      typeof rules.sourceId !== "string" || !rules.sourceId.trim() ||
      rules.exchangeCompatibility !== "UNKNOWN" ||
      rules.marginMode !== "ISOLATED" ||
      rules.crossMargin !== false ||
      rules.autoAddMargin !== false ||
      !Number.isInteger(rules.maxLeverage) ||
      rules.maxLeverage < E2_MARGIN_POLICY.minLeverage ||
      rules.maxLeverage > E2_MARGIN_POLICY.maxLeverage ||
      !Number.isInteger(rules.minLeverage) ||
      rules.minLeverage < E2_MARGIN_POLICY.minLeverage ||
      rules.minLeverage > rules.maxLeverage ||
      !validNonnegative(rules.takerFeeRateExact) ||
      parseD4Decimal(rules.takerFeeRateExact) >= MAX_RATE ||
      rules.takerFeeRateUnit !== "fraction_per_notional" ||
      !Array.isArray(rules.maintenanceTiers) ||
      rules.maintenanceTiers.length === 0) {
    return { status: "UNKNOWN", reason: "margin_rules_missing_or_unverified" };
  }

  let expectedFloor = 0n;
  for (let index = 0; index < rules.maintenanceTiers.length; index += 1) {
    const tier = rules.maintenanceTiers[index];
    if (!isRecord(tier) ||
        !validNonnegative(tier.notionalFloorUsdtExact) ||
        parseD4Decimal(tier.notionalFloorUsdtExact) !== expectedFloor ||
        !(tier.notionalCapUsdtExact === null || validPositive(tier.notionalCapUsdtExact)) ||
        (tier.notionalCapUsdtExact !== null &&
          parseD4Decimal(tier.notionalCapUsdtExact) <= expectedFloor) ||
        !validNonnegative(tier.maintenanceRateExact) ||
        parseD4Decimal(tier.maintenanceRateExact) >= MAX_RATE ||
        !validNonnegative(tier.maintenanceDeductionUsdtExact) ||
        !Number.isInteger(tier.maxLeverage) ||
        tier.maxLeverage < rules.minLeverage ||
        tier.maxLeverage > rules.maxLeverage ||
        (index < rules.maintenanceTiers.length - 1 && tier.notionalCapUsdtExact === null) ||
        (index === rules.maintenanceTiers.length - 1 && tier.notionalCapUsdtExact !== null)) {
      return { status: "UNKNOWN", reason: "maintenance_tiers_incomplete_or_invalid" };
    }
    if (tier.notionalCapUsdtExact !== null) {
      expectedFloor = parseD4Decimal(tier.notionalCapUsdtExact);
    }
  }
  return {
    status: "OK",
    reason: null,
    modelStatus: "MODEL_ONLY",
    exchangeCompatibility: "UNKNOWN",
  };
}

export function selectE2MaintenanceTier(notionalUsdtExact, rules) {
  const validation = validateE2MarginRules(rules);
  const notional = parseD4Decimal(notionalUsdtExact);
  if (validation.status !== "OK" || notional === null || notional < 0n) {
    return { status: "UNKNOWN", reason: validation.reason ?? "notional_invalid", tier: null };
  }
  const tier = rules.maintenanceTiers.find(item => {
    const floor = parseD4Decimal(item.notionalFloorUsdtExact);
    const cap = item.notionalCapUsdtExact === null ? null : parseD4Decimal(item.notionalCapUsdtExact);
    return notional >= floor && (cap === null || notional < cap);
  });
  if (!tier) return { status: "UNKNOWN", reason: "maintenance_tier_not_covered", tier: null };
  const maintenance = d4Mul(notional, parseD4Decimal(tier.maintenanceRateExact)) -
    parseD4Decimal(tier.maintenanceDeductionUsdtExact);
  return {
    status: maintenance < 0n ? "UNKNOWN" : "OK",
    reason: maintenance < 0n ? "maintenance_deduction_exceeds_requirement" : null,
    tier,
    maintenanceUsdtExact: maintenance < 0n ? null : formatD4Decimal(maintenance),
  };
}
