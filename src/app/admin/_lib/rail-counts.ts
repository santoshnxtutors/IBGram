import "server-only";

import { prisma } from "@/lib/db";
import { isMissingTableError } from "@/lib/db-errors";

import type { StaffContext } from "./access";
import type { Capability } from "./capabilities";
import { scopeWhere, withScope } from "./scope";

/** What is waiting behind one rail item, for this person. */
export type RailCount = { count: number; label: string };

/** Keyed by nav href. Nothing to count, nothing held, or a failed count: absent. */
export type RailCounts = Record<string, RailCount>;

type Counter = {
  href: string;
  /** The capability the rail item itself needs; no point counting what cannot be opened. */
  capability: Capability;
  label: string;
  /** Counts what is addressed to the viewer's StaffMember row. */
  personal?: true;
  count: (ctx: StaffContext) => Promise<number>;
};

/**
 * The rail's live action counts (adminplan §4.7). Each is one count against an
 * existing index and uses the same predicate as the page it labels, so the
 * number on the rail is the number on the page.
 *
 * The inbox is not here: the shell reads it once with `myInbox` for the bell,
 * and the rail takes its unread figure from that.
 */
export const RAIL_COUNTERS: readonly Counter[] = [
  {
    href: "/admin/work",
    capability: "leads.manage",
    label: "open",
    personal: true,
    // WorkItem [assigneeId, status, dueAt]; My work's "open" figure. Their own
    // rows, which every reach includes.
    count: (ctx) => prisma.workItem.count({ where: { assigneeId: ctx.staffId, status: "open" } }),
  },
  {
    href: "/admin/problems",
    capability: "people.edit",
    label: "waiting",
    // WorkItem [needsHelp, status]; problemsQueue's predicate, inside the viewer's reach.
    count: (ctx) =>
      prisma.workItem.count({ where: withScope({ needsHelp: true, status: "open" }, scopeWhere(ctx, "work")) }),
  },
  {
    href: "/admin/leads",
    capability: "leads.view",
    label: "new",
    // ContactLead [status], inside the viewer's territory like the ledger.
    count: (ctx) => prisma.contactLead.count({ where: withScope({ status: "new" as const }, scopeWhere(ctx, "leads")) }),
  },
  {
    href: "/admin/approvals",
    capability: "money.approve",
    label: "to decide",
    // The approvals queue's two halves: Refund [status, createdAt], Payout [status, periodEnd].
    count: async () => {
      const [refunds, payouts] = await Promise.all([
        prisma.refund.count({ where: { status: "requested" } }),
        prisma.payout.count({ where: { status: "draft" } }),
      ]);
      return refunds + payouts;
    },
  },
];

/**
 * Counts for the items this person can open.
 *
 * Never throws. The shell renders on every admin page, and a badge is a
 * decoration: one count failing must cost that badge, not the page. A missing
 * table (an environment behind on migrations) is expected and silent; any
 * other failure is logged, so a broken count is visible in the server log
 * rather than merely absent from the rail.
 */
export async function railCounts(ctx: StaffContext): Promise<RailCounts> {
  // The cutover owner has no StaffMember row: nothing is addressed to them.
  const hasStaffRow = !ctx.staffId.startsWith("env:");
  const held: ReadonlySet<string> = ctx.capabilities;
  const counters = RAIL_COUNTERS.filter(
    (counter) => held.has(counter.capability) && (hasStaffRow || !counter.personal),
  );

  const settled = await Promise.allSettled(counters.map((counter) => counter.count(ctx)));
  const counts: RailCounts = {};
  settled.forEach((result, index) => {
    const counter = counters[index];
    if (result.status === "fulfilled") {
      if (result.value > 0) counts[counter.href] = { count: result.value, label: counter.label };
      return;
    }
    if (!isMissingTableError(result.reason)) console.error(`[rail] count for ${counter.href} failed`, result.reason);
  });
  return counts;
}
