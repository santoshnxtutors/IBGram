import { add, percentOf, round, toMoney, zero, type Money } from "./decimal";

/**
 * What IB Gram keeps, and which rule decided it.
 *
 * Pure: this resolves and computes, it does not query. The ladder is the whole
 * feature, and a ladder that resolves differently on two runs is a tutor
 * disputing their statement — so every tie here breaks deterministically, and
 * the resolved rule is returned alongside the amount so a payout can say WHY
 * it took what it took.
 */

export type CommissionScope = "global" | "city" | "tutor" | "subject";

export type CommissionRuleInput = {
  id: string;
  scope: string;
  refId: string | null;
  /** A percentage, e.g. 20 for 20%. */
  percentage: Money | number | string;
  flatFee?: Money | number | string | null;
  /** tuition | package */
  appliesTo: string;
  priority: number;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  enabled: boolean;
};

/** What a rule is being resolved against. */
export type CommissionContext = {
  tutorId?: string | null;
  citySlug?: string | null;
  subject?: string | null;
  /** tuition | package */
  appliesTo?: string;
  /** The moment the earning happened — NOT "now". */
  on: Date;
};

/**
 * The fallback when no rule matches.
 *
 * Stated as a constant rather than left to a magic number at a call site: the
 * spec requires that "no rule falls back to the global default", and a default
 * nobody can find is a default nobody reviews.
 */
export const DEFAULT_COMMISSION_PERCENTAGE = 20;

/**
 * How specific each scope is. A `tutor` rule beats a `city` rule at the same
 * priority, because it was written about this exact person.
 */
const SCOPE_SPECIFICITY: Record<string, number> = {
  tutor: 3,
  subject: 2,
  city: 1,
  global: 0,
};

function specificity(scope: string): number {
  return Object.hasOwn(SCOPE_SPECIFICITY, scope) ? SCOPE_SPECIFICITY[scope]! : -1;
}

/** Case-insensitive, whitespace-tolerant: refIds arrive from forms and slugs. */
function sameRef(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
}

/**
 * Is this rule in force for this earning?
 *
 * Dates are inclusive of `effectiveFrom` and EXCLUSIVE of `effectiveTo`, so
 * two rules written back-to-back on the same instant cannot both apply. A rule
 * with no `effectiveTo` runs forever.
 */
export function ruleApplies(rule: CommissionRuleInput, context: CommissionContext): boolean {
  if (!rule.enabled) return false;

  const at = context.on.getTime();
  if (at < rule.effectiveFrom.getTime()) return false;
  if (rule.effectiveTo && at >= rule.effectiveTo.getTime()) return false;

  // `appliesTo` defaults to tuition on both sides so an older rule with no
  // value set still matches ordinary earnings.
  const wants = (context.appliesTo ?? "tuition").trim().toLowerCase();
  if ((rule.appliesTo ?? "tuition").trim().toLowerCase() !== wants) return false;

  if (rule.scope === "global") return true;
  if (rule.scope === "tutor") return sameRef(rule.refId, context.tutorId);
  if (rule.scope === "city") return sameRef(rule.refId, context.citySlug);
  if (rule.scope === "subject") return sameRef(rule.refId, context.subject);

  // An unknown scope never matches. Silently treating it as global would let a
  // typo in a migration take commission off every tutor in the country.
  return false;
}

/**
 * Order candidate rules the way the ladder reads them.
 *
 * Lowest `priority` first, then the narrowest scope, then the most recently
 * effective, then `id`. The final `id` tie-break is what makes the whole thing
 * deterministic: without it two equally-ranked rules resolve in whatever order
 * the database returned, and the same session can be billed two ways.
 */
export function orderRules(rules: readonly CommissionRuleInput[]): CommissionRuleInput[] {
  return [...rules].sort(
    (a, b) =>
      a.priority - b.priority ||
      specificity(b.scope) - specificity(a.scope) ||
      b.effectiveFrom.getTime() - a.effectiveFrom.getTime() ||
      a.id.localeCompare(b.id),
  );
}

export type ResolvedCommission = {
  /** Null when nothing matched and the global default was used. */
  ruleId: string | null;
  percentage: Money;
  flatFee: Money;
  /** Human-readable, for the payout statement. */
  source: string;
};

/** Which rule governs this earning. */
export function resolveCommission(
  rules: readonly CommissionRuleInput[],
  context: CommissionContext,
): ResolvedCommission {
  for (const rule of orderRules(rules)) {
    if (!ruleApplies(rule, context)) continue;
    return {
      ruleId: rule.id,
      percentage: toMoney(rule.percentage),
      flatFee: rule.flatFee === null || rule.flatFee === undefined ? zero() : toMoney(rule.flatFee),
      source: rule.scope === "global" ? "global rule" : `${rule.scope} rule`,
    };
  }

  return {
    ruleId: null,
    percentage: toMoney(DEFAULT_COMMISSION_PERCENTAGE),
    flatFee: zero(),
    source: "global default (no rule matched)",
  };
}

export type CommissionBreakdown = {
  gross: Money;
  commission: Money;
  net: Money;
  percentage: Money;
  flatFee: Money;
  ruleId: string | null;
  source: string;
};

/**
 * Split an earning into what the tutor keeps and what IB Gram takes.
 *
 * The flat fee is added to the percentage, then the whole commission is capped
 * at the gross. Without the cap, a flat fee larger than a small session's value
 * produces a NEGATIVE net — a statement that says the tutor owes us money for
 * having taught a class, which is never what anybody intended by a fee.
 */
export function splitEarning(
  grossInput: Money | number | string,
  resolved: ResolvedCommission,
): CommissionBreakdown {
  const gross = round(toMoney(grossInput));

  const fromPercentage = percentOf(gross, resolved.percentage);
  const raw = add(fromPercentage, round(resolved.flatFee));

  // Never more than the earning itself, and never negative.
  const commission = raw.greaterThan(gross) ? gross : raw.isNegative() ? zero() : raw;
  const net = round(gross.minus(commission));

  return {
    gross,
    commission: round(commission),
    net,
    percentage: resolved.percentage,
    flatFee: round(resolved.flatFee),
    ruleId: resolved.ruleId,
    source: resolved.source,
  };
}

/** Resolve and split in one step, for the common case. */
export function commissionFor(
  grossInput: Money | number | string,
  rules: readonly CommissionRuleInput[],
  context: CommissionContext,
): CommissionBreakdown {
  return splitEarning(grossInput, resolveCommission(rules, context));
}
