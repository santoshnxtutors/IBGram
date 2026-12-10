import "server-only";

import type { StaffLevel } from "@prisma/client";

import { prisma } from "@/lib/db";

import {
  pendingRecipients,
  type NaturalKey,
  type NotificationDraft,
} from "./notification";

export {
  breachNotification,
  leadRecordHref,
  notificationKey,
  pendingRecipients,
  type NotificationDraft,
  type NotificationPriority,
} from "./notification";

/**
 * Raising a notification.
 *
 * The spine and the escalation target already worked; the notice had nowhere
 * to go, so a breach escalated to nobody. This is the delivery half.
 *
 * In-app only. Email is Phase 6 and this environment has an SES sandbox
 * history plus a volume guard, so a module that silently started sending
 * would be the wrong thing to discover in production.
 *
 * Two rules hold everywhere:
 *
 *   1. **Nothing here throws.** A notification is a side effect of somebody
 *      else's write. `sweepBreaches` stamps a breach and then announces it; if
 *      announcing failed loudly, the stamp would be rolled back or the sweep
 *      would abandon the remaining leads, and a lost notice would have cost us
 *      the breach record itself. Failures come back as `error` for the caller
 *      to log.
 *   2. **No recipient is "nobody".** An escalation with no named target fans
 *      out to every lead rather than being dropped, because an escalation
 *      nobody receives is indistinguishable from no SLA policy at all.
 */

export type RaiseResult = {
  created: number;
  /** Recipients who already had this exact notice, by natural key. */
  duplicates: number;
  /** Null on success. Never thrown — see rule 1. */
  error: string | null;
};

/**
 * How many people one fan-out may notify.
 *
 * A cap, because the fan-out exists for the case where nobody specific owns
 * the escalation, and "notify every lead" on a first sweep of 500 historic
 * breaches should write a handful of rows per lead, not a mailbomb. There are
 * never twenty-five leads; if there are, the policy needs a named target.
 */
export const ESCALATION_FANOUT_LIMIT = 25;

/**
 * Levels that count as "every lead" for an escalation with no named target.
 *
 * Annotated with the Prisma enum rather than left to inference: `level` is an
 * enum column, so a bare `string[]` here is not assignable to the `in` filter
 * and the build fails on it (TS2322) even though the values are right.
 */
const ESCALATION_LEVELS: StaffLevel[] = ["lead", "owner"];

function describe(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Could not raise the notification.";
}

/**
 * Who an escalation actually reaches.
 *
 * `escalationTarget()` resolves the policy's named person, then the owner's
 * team lead, then null. This turns that answer into inboxes:
 *
 *   - a named target who is still active gets it alone;
 *   - a named target who has been offboarded is treated as no target at all,
 *     because an escalation sitting with somebody who has stopped signing in
 *     is the same silent drop as not raising one — the exact failure
 *     `assignLeadAction` already refuses for ordinary assignment;
 *   - no usable target fans out to every active lead.
 *
 * Returns an empty list rather than throwing if the staff tables cannot be
 * read, so a missing migration degrades to "nobody was told" with an error on
 * the raise, not to a dead sweep.
 *
 * ponytail: one fan-out query per breached lead. A first run of 500 repeats it
 * 500 times against a handful of rows; memoise it per sweep if it ever shows
 * up in the sweep's duration.
 */
export async function escalationRecipients(targetStaffId: string | null): Promise<string[]> {
  try {
    // `env:` ids belong to the cutover owner, who has no StaffMember row yet.
    // Notification.staffId is a foreign key, so writing one would throw.
    if (targetStaffId && !targetStaffId.startsWith("env:")) {
      const named = await prisma.staffMember.findFirst({
        where: { id: targetStaffId, status: "active" },
        select: { id: true },
      });
      if (named) return [named.id];
    }

    const leads = await prisma.staffMember.findMany({
      where: { status: "active", level: { in: ESCALATION_LEVELS } },
      orderBy: { createdAt: "asc" },
      take: ESCALATION_FANOUT_LIMIT,
      select: { id: true },
    });
    return leads.map((row) => row.id);
  } catch {
    return [];
  }
}

/**
 * Write one notification per recipient who has not had this one already.
 *
 * The de-duplication is a read of the natural keys that exist followed by a
 * filtered `createMany`, which is the cheap half of what a unique index would
 * do — see the note on `notificationKey`.
 */
export async function raiseNotification(
  draft: NotificationDraft,
  recipients: readonly string[],
): Promise<RaiseResult> {
  const key: NaturalKey = {
    kind: draft.kind,
    subjectType: draft.subjectType,
    subjectId: draft.subjectId,
  };

  const to = [...new Set(recipients.filter((id) => Boolean(id) && !id.startsWith("env:")))];
  if (to.length === 0) {
    // Reported, not swallowed: "nobody to tell" is the failure this module was
    // written to make impossible, so the caller gets to log it.
    return { created: 0, duplicates: 0, error: `No recipient for ${draft.kind}.` };
  }

  try {
    const existing = await prisma.notification.findMany({
      where: {
        staffId: { in: to },
        kind: key.kind,
        subjectType: key.subjectType,
        subjectId: key.subjectId,
      },
      select: { staffId: true, kind: true, subjectType: true, subjectId: true },
    });

    const fresh = pendingRecipients(to, key, existing);
    if (fresh.length === 0) return { created: 0, duplicates: to.length, error: null };

    const written = await prisma.notification.createMany({
      data: fresh.map((staffId) => ({
        staffId,
        kind: draft.kind,
        title: draft.title,
        body: draft.body,
        href: draft.href,
        priority: draft.priority,
        subjectType: draft.subjectType,
        subjectId: draft.subjectId,
      })),
    });

    return { created: written.count, duplicates: to.length - fresh.length, error: null };
  } catch (caught) {
    return { created: 0, duplicates: 0, error: describe(caught) };
  }
}
