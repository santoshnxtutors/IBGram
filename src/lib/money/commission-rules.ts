import "server-only";

import { prisma } from "@/lib/db";
import type { CommissionRuleInput } from "@/lib/money/commission";
import { toMoney } from "@/lib/money/decimal";

/**
 * Reading the commission rules in force. Shared by the admin console and the
 * tutor surfaces so neither imports the other's internals.
 */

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
