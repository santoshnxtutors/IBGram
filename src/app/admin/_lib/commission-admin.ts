import "server-only";

import { prisma } from "@/lib/db";
import {
  DEFAULT_COMMISSION_PERCENTAGE,
  resolveCommission,
  type CommissionRuleInput,
} from "@/lib/money/commission";
import { formatMoney, toMoney, toStored, MoneyError, type Money } from "@/lib/money/decimal";

import { requireConfirmed, requireCapability } from "./access";
import { mutateAs } from "./audit";

/**
 * Managing the rules that decide what IB Gram keeps.
 *
 * Kept out of `src/lib/money/commission.ts` on purpose, exactly as
 * `routing-admin.ts` is kept out of `src/lib/leads/routing.ts`: that module is
 * pure and resolves, this one is the admin surface and writes. Mixing them
 * would drag Prisma and the audit spine into the thing the money tests import.
 *
 * Every write goes through `mutateAs`, so a rule change lands in the same
 * transaction as its audit row. A commission rate silently edited is every
 * future payout changing figure with no explanation — and the tutor who asks
 * why their rate moved has nothing to be shown.
 */

export class CommissionAdminError extends Error {}

/** The four scopes, narrowest last — the order the ladder breaks ties in. */
export const SCOPES = [
  { value: "global", label: "Everyone", detail: "The house rate. One of these should always exist." },
  { value: "city", label: "A city", detail: "Matched on the city slug, e.g. gurgaon." },
  { value: "subject", label: "A subject", detail: "Matched on the subject name as it is stored." },
  { value: "tutor", label: "One tutor", detail: "Matched on the tutor's id. Beats a city or subject rule." },
] as const;

const SCOPE_VALUES = new Set(SCOPES.map((scope) => scope.value));

export const APPLIES_TO = [
  { value: "tuition", label: "Tuition" },
  { value: "package", label: "A package" },
] as const;

const APPLIES_TO_VALUES = new Set(APPLIES_TO.map((entry) => entry.value));

export type RuleInput = {
  scope: string;
  refId?: string | null;
  /** A percentage as typed, e.g. "18.5". Parsed as a Decimal, never a float. */
  percentage: string;
  flatFee?: string | null;
  appliesTo: string;
  priority: number;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  enabled?: boolean;
  note?: string | null;
};

/**
 * A typed amount or rate, or a refusal naming the field.
 *
 * `toMoney` is the single door into the money code and the only place a "20%"
 * or a "1,500" is stopped. Caught and renamed here so the operator is told
 * which field they fat-fingered rather than meeting "Not an amount: 20%".
 */
function parseAmount(raw: string, label: string): Money {
  try {
    return toMoney(raw);
  } catch (caught) {
    throw new CommissionAdminError(
      caught instanceof MoneyError ? `${label}: ${caught.message}` : `${label} is not a number.`,
    );
  }
}

/** `new Date("")` is Invalid Date, which Prisma stores as a null-ish disaster. */
function readDate(value: string | null | undefined, fallback: Date | null): Date | null {
  const text = (value ?? "").trim();
  if (!text) return fallback;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) throw new CommissionAdminError(`"${text}" is not a date.`);
  return date;
}

/**
 * Everything a rule row needs, validated.
 *
 * The percentage and the flat fee go through `toMoney`, so a typo like "20%"
 * or "1,500" is refused at the boundary rather than reaching a Decimal column
 * as something nobody can reconcile. Returned as fixed-scale STRINGS: that is
 * what a Decimal column wants, and it is the only form that cannot have picked
 * up a float error on the way in.
 */
function validate(input: RuleInput): {
  scope: string;
  refId: string | null;
  percentage: string;
  flatFee: string | null;
  appliesTo: string;
  priority: number;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  note: string | null;
} {
  const scope = (input.scope ?? "").trim();
  if (!SCOPE_VALUES.has(scope as (typeof SCOPES)[number]["value"])) {
    throw new CommissionAdminError("Choose one of the four scopes.");
  }

  const refId = (input.refId ?? "").trim() || null;
  if (scope === "global" && refId) {
    // A global rule with a refId reads as scoped and resolves as global, which
    // is the kind of disagreement nobody finds until a payout is wrong.
    throw new CommissionAdminError("A global rule applies to everyone, so it takes no city, tutor or subject.");
  }
  if (scope !== "global" && !refId) {
    throw new CommissionAdminError(`A ${scope} rule needs the ${scope} it applies to.`);
  }

  const appliesTo = (input.appliesTo ?? "tuition").trim();
  if (!APPLIES_TO_VALUES.has(appliesTo as (typeof APPLIES_TO)[number]["value"])) {
    throw new CommissionAdminError("A rule applies either to tuition or to a package.");
  }

  const percentage = parseAmount((input.percentage ?? "").trim(), "Percentage");
  if (percentage.isNegative() || percentage.greaterThan(100)) {
    // Over 100% is a tutor owing money for having taught; `splitEarning` caps
    // it, so the figure would silently stop meaning what the rule says.
    throw new CommissionAdminError("Percentage must be between 0 and 100.");
  }

  let flatFee: string | null = null;
  const feeText = (input.flatFee ?? "").trim();
  if (feeText) {
    const parsed = parseAmount(feeText, "Flat fee");
    if (parsed.isNegative()) throw new CommissionAdminError("A flat fee cannot be negative.");
    flatFee = toStored(parsed);
  }

  const priority = Number(input.priority);
  if (!Number.isFinite(priority) || priority < 0 || priority > 10_000) {
    throw new CommissionAdminError("Priority must be a whole number between 0 and 10000.");
  }

  const effectiveFrom = readDate(input.effectiveFrom, new Date())!;
  const effectiveTo = readDate(input.effectiveTo, null);
  if (effectiveTo && effectiveTo.getTime() <= effectiveFrom.getTime()) {
    throw new CommissionAdminError("The end date must be after the start date.");
  }

  return {
    scope,
    refId,
    percentage: toStored(percentage),
    flatFee,
    appliesTo,
    priority: Math.round(priority),
    effectiveFrom,
    effectiveTo,
    note: (input.note ?? "").trim() || null,
  };
}

/**
 * Changing what IB Gram keeps is moving money.
 *
 * These three writers decide the split applied to EVERY future earning — in
 * `recordPayment`, in `recordSessionDelivered`, in a refund clawback and in
 * every payout statement. They were gated on `automation.manage` alone, which
 * a `lead` holds, and which is deliberately NOT in `REASON_REQUIRED`. The
 * capability baseline's own comment says a lead "cannot change access, move
 * money, or publish content" — and setting the global rate to 0% from that
 * account is moving money, for every tutor, from one unconfirmed click.
 *
 * `money.approve` with a typed reason instead: the same bar as approving a
 * single refund, for a change that reprices all of them.
 */
export async function createRule(input: RuleInput, reason: string) {
  const ctx = await requireConfirmed("money.approve", reason);
  const clean = validate(input);

  return mutateAs(ctx, {
    action: "commission_rule.create",
    reason,
    entityType: "CommissionRule",
    metadata: { scope: clean.scope, refId: clean.refId, percentage: clean.percentage },
    run: (tx) =>
      tx.commissionRule.create({
        data: {
          scope: clean.scope,
          refId: clean.refId,
          percentage: clean.percentage,
          flatFee: clean.flatFee,
          appliesTo: clean.appliesTo,
          priority: clean.priority,
          effectiveFrom: clean.effectiveFrom,
          effectiveTo: clean.effectiveTo,
          enabled: input.enabled ?? true,
          note: clean.note,
        },
      }),
  });
}

export async function updateRule(id: string, input: RuleInput, reason: string) {
  const ctx = await requireConfirmed("money.approve", reason);
  const clean = validate(input);

  const before = await prisma.commissionRule.findUnique({ where: { id } });
  if (!before) throw new CommissionAdminError("That rule no longer exists.");

  return mutateAs(ctx, {
    action: "commission_rule.update",
    reason,
    entityType: "CommissionRule",
    entityId: id,
    before,
    metadata: { scope: clean.scope, percentage: clean.percentage },
    run: (tx) =>
      tx.commissionRule.update({
        where: { id },
        data: {
          scope: clean.scope,
          refId: clean.refId,
          percentage: clean.percentage,
          flatFee: clean.flatFee,
          appliesTo: clean.appliesTo,
          priority: clean.priority,
          effectiveFrom: clean.effectiveFrom,
          effectiveTo: clean.effectiveTo,
          enabled: input.enabled ?? true,
          note: clean.note,
        },
      }),
  });
}

/**
 * Disable rather than delete, and never retro-edit a rule a payout used.
 *
 * `PayoutLine.ruleId` names the rule that priced each session, so a deleted
 * rule turns every statement that cited it into a dangling id — and the first
 * question anybody asks about a figure is which rule produced it. Disabling
 * has the same effect on future earnings, because `ruleApplies` only ever
 * returns true for `enabled`.
 */
export async function setRuleEnabled(id: string, enabled: boolean, reason: string) {
  const ctx = await requireConfirmed("money.approve", reason);
  const before = await prisma.commissionRule.findUnique({ where: { id } });
  if (!before) throw new CommissionAdminError("That rule no longer exists.");

  return mutateAs(ctx, {
    action: enabled ? "commission_rule.enable" : "commission_rule.disable",
    entityType: "CommissionRule",
    entityId: id,
    before,
    run: (tx) => tx.commissionRule.update({ where: { id }, data: { enabled } }),
  });
}

/** Prisma rows in the shape the pure resolver wants. */
export function toRuleInputs(
  rows: ReadonlyArray<{
    id: string;
    scope: string;
    refId: string | null;
    percentage: unknown;
    flatFee: unknown;
    appliesTo: string;
    priority: number;
    effectiveFrom: Date;
    effectiveTo: Date | null;
    enabled: boolean;
  }>,
): CommissionRuleInput[] {
  return rows.map((row) => ({
    id: row.id,
    scope: row.scope,
    refId: row.refId,
    // Already a Prisma.Decimal off the wire; `toMoney` passes it through and
    // refuses anything that is not finite rather than poisoning a total.
    percentage: toMoney(row.percentage),
    flatFee: row.flatFee === null || row.flatFee === undefined ? null : toMoney(row.flatFee),
    appliesTo: row.appliesTo,
    priority: row.priority,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    enabled: row.enabled,
  }));
}

/** Every rule in force, newest-effective first within each priority. */
export async function loadRules(options: { enabledOnly?: boolean } = {}): Promise<CommissionRuleInput[]> {
  const rows = await prisma.commissionRule.findMany({
    where: options.enabledOnly ? { enabled: true } : {},
    orderBy: [{ priority: "asc" }, { effectiveFrom: "desc" }, { id: "asc" }],
  });
  return toRuleInputs(rows);
}

export type CommissionPreview = {
  /** Null when no rule matched and the house default was used. */
  ruleId: string | null;
  /** "20.00" — a string, because a rate is a Decimal everywhere else too. */
  percentage: string;
  /** Formatted, or null when there is no flat fee — never a formatted zero. */
  flatFee: string | null;
  source: string;
  note: string | null;
  /** True when the answer is `DEFAULT_COMMISSION_PERCENTAGE`, not a rule. */
  isDefault: boolean;
};

/**
 * What rate would this tutor get for this subject, on this date?
 *
 * The dry run the routing console proved the value of: a rate is otherwise
 * only ever proved by the next payout, and if the ladder resolves differently
 * from what the author expected, that payout has already been approved and
 * paid at the wrong rate. This reads the rules and nothing else — no rule is
 * created, no payout is touched.
 *
 * `on` is a parameter rather than a clock inside the function so a reviewer can
 * ask the same question about a future rate change, and so the answer is
 * reproducible in a test.
 */
export async function previewCommission(input: {
  tutorId?: string | null;
  citySlug?: string | null;
  subject?: string | null;
  appliesTo?: string;
  on?: Date;
}): Promise<CommissionPreview> {
  await requireCapability("automation.manage");

  const on = input.on ?? new Date();
  const rules = await loadRules({ enabledOnly: true });
  const resolved = resolveCommission(rules, {
    tutorId: input.tutorId ?? null,
    citySlug: input.citySlug ?? null,
    subject: input.subject ?? null,
    appliesTo: input.appliesTo ?? "tuition",
    on,
  });

  return {
    ruleId: resolved.ruleId,
    percentage: toStored(resolved.percentage),
    // Null rather than a formatted zero: "20% plus ₹0.00" reads as a rule that
    // charges a fee, and the whole point of the preview is to be unambiguous.
    flatFee: resolved.flatFee.isZero() ? null : formatMoney(resolved.flatFee),
    source: resolved.source,
    note: resolved.ruleId ? await ruleNote(resolved.ruleId) : null,
    isDefault: resolved.ruleId === null,
  };
}

/** The author's note on a rule, so a preview can name the rule in words. */
async function ruleNote(id: string): Promise<string | null> {
  const row = await prisma.commissionRule.findUnique({ where: { id }, select: { note: true } });
  return row?.note ?? null;
}

/** Shown on the console so the fallback is not a number nobody can find. */
export const HOUSE_DEFAULT_PERCENTAGE = DEFAULT_COMMISSION_PERCENTAGE;
