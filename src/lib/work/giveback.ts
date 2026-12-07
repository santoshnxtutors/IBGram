import "server-only";

import { prisma } from "@/lib/db";
import type { Prisma } from "@prisma/client";

/**
 * The give-back sweep: the other half of "move all work to…".
 *
 * A cover arrangement stamps `handedFromId` and `giveBackAt` on every lead and
 * work item it moves. This is what honours the return date. Without it the
 * seven days are a comment in the audit log rather than a thing that happens,
 * and the colleague who covered one week of leave keeps the queue for good.
 *
 * Shaped like `leads/breach.ts` and for the same reason: idempotent, so it can
 * be pointed at a scheduler or run twice by two impatient people and still have
 * the effect of running once. Each row is updated with the same `giveBackAt`
 * condition the scan used still in the WHERE, and the update clears the stamp —
 * so the second pass matches nothing rather than bouncing the item back and
 * forth.
 *
 * Writes its audit rows with `actorId: null`. The return is the rule firing,
 * not a decision somebody made; attributing it to whoever happened to press
 * the button would make the trail claim a person moved work they never saw.
 */

export type GiveBackResult = {
  /** Rows whose return date had passed when the sweep ran. */
  scanned: number;
  leadsReturned: number;
  workReturned: number;
  /**
   * Rows that stayed with the covering colleague because the original holder is
   * no longer active. See the comment on `returnTo`.
   */
  kept: number;
};

/**
 * How many rows one pass will return.
 *
 * A cap, as in the breach sweep: the first run after a long-lived cover
 * arrangement expires could touch a whole queue, and holding locks across both
 * tables for that is worse than simply running again.
 */
const SWEEP_LIMIT = 500;

type Holder = { id: string; status: string } | null;

/**
 * Who a covered row goes back to, or null to leave it where it is.
 *
 * Returning work to somebody whose account is paused or offboarded would
 * recreate the exact bug the assignment guards exist to stop: the row has an
 * owner, so it never appears as unassigned, and that owner never opens the
 * console again. So an expired cover whose original holder has gone simply
 * ends — the stamp is cleared, the work stays with the active person already
 * doing it, and the audit row says that is what happened.
 */
export function returnTo(handedFrom: Holder): string | null {
  if (!handedFrom) return null;
  return handedFrom.status === "active" ? handedFrom.id : null;
}

export async function runGiveBack(now: Date = new Date()): Promise<GiveBackResult> {
  const due = { not: null, lte: now } as const;
  const handedFromSelect = { select: { id: true, status: true } } as const;

  const [leads, work] = await Promise.all([
    prisma.lead.findMany({
      where: { giveBackAt: due },
      orderBy: { giveBackAt: "asc" },
      take: SWEEP_LIMIT,
      select: { id: true, ownerId: true, handedFromId: true, handedFrom: handedFromSelect },
    }),
    prisma.workItem.findMany({
      where: { giveBackAt: due },
      orderBy: { giveBackAt: "asc" },
      take: SWEEP_LIMIT,
      select: { id: true, assigneeId: true, handedFromId: true, handedFrom: handedFromSelect },
    }),
  ]);

  let leadsReturned = 0;
  let workReturned = 0;
  let kept = 0;

  for (const lead of leads) {
    const target = returnTo(lead.handedFrom);
    const moved = await prisma.lead.updateMany({
      // The whole precondition, not just "a stamp is present": a row re-covered
      // between the read and this write still carries a stamp, and `not: null`
      // would cancel that new arrangement and send the row to the target read a
      // moment ago. Clearing the stamp still makes a second pass match nothing.
      where: { id: lead.id, giveBackAt: due },
      data: {
        ...(target ? { ownerId: target } : {}),
        handedFromId: null,
        giveBackAt: null,
      },
    });
    // Another pass already took this one.
    if (moved.count === 0) continue;

    if (target) leadsReturned += 1;
    else kept += 1;

    await writeAudit({
      action: target ? "lead.giveback" : "lead.giveback.kept",
      entityType: "Lead",
      entityId: lead.id,
      metadata: {
        from: lead.ownerId,
        to: target,
        originalOwnerId: lead.handedFromId,
        originalOwnerStatus: lead.handedFrom?.status ?? null,
        returnedAt: now.toISOString(),
      },
    });
  }

  for (const item of work) {
    const target = returnTo(item.handedFrom);
    const moved = await prisma.workItem.updateMany({
      where: { id: item.id, giveBackAt: due },
      data: {
        ...(target ? { assigneeId: target } : {}),
        handedFromId: null,
        giveBackAt: null,
      },
    });
    if (moved.count === 0) continue;

    if (target) workReturned += 1;
    else kept += 1;

    await writeAudit({
      action: target ? "work.giveback" : "work.giveback.kept",
      entityType: "WorkItem",
      entityId: item.id,
      metadata: {
        from: item.assigneeId,
        to: target,
        originalAssigneeId: item.handedFromId,
        originalAssigneeStatus: item.handedFrom?.status ?? null,
        returnedAt: now.toISOString(),
      },
    });
  }

  return { scanned: leads.length + work.length, leadsReturned, workReturned, kept };
}

/** A failed audit insert must not abandon the rest of the sweep mid-queue. */
async function writeAudit(data: {
  action: string;
  entityType: string;
  entityId: string;
  // `Prisma.InputJsonObject`, not `Record<string, unknown>`: a Json column
  // cannot hold `undefined`, so Prisma's input type excludes it and the wider
  // record is not assignable. Typing it correctly here is better than casting
  // at the call, which would also silence a genuinely bad value later.
  metadata: Prisma.InputJsonObject;
}): Promise<void> {
  await prisma.auditLog.create({ data: { actorId: null, ...data } }).catch(() => undefined);
}
