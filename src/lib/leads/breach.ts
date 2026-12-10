import "server-only";

import { prisma } from "@/lib/db";
import { breachNotification, escalationRecipients, raiseNotification } from "@/lib/notify";

import { escalationTarget, newlyBreached, type SlaPolicyInput } from "./sla";

/**
 * The breach sweep.
 *
 * A breach is STAMPED, not derived. Deriving it on read looks simpler and is
 * wrong in two ways: the escalation has no moment to fire from, and editing a
 * policy retroactively un-breaches leads that already escalated — so the
 * console disagrees with the notifications people already acted on.
 *
 * Stamping once, from here, makes a breach a fact with a time. That also makes
 * the sweep safe to run on any schedule: `newlyBreached` only returns leads
 * with no stamp, so running it twice escalates once.
 */

export type SweepResult = {
  scanned: number;
  breached: number;
  escalated: number;
  /** Lead ids stamped by this run, for the caller to log or notify on. */
  leadIds: string[];
  /** Leads whose stamp could not be written; the next run tries them again. */
  failed: number;
};

/**
 * How many overdue leads one pass will stamp.
 *
 * A cap, because the first run after this ships will find every historic
 * overdue lead at once. Stamping tens of thousands in a single transaction
 * would hold locks across the whole table; the sweep simply runs again.
 */
const SWEEP_LIMIT = 500;

export async function sweepBreaches(now: Date = new Date()): Promise<SweepResult> {
  const candidates = await prisma.lead.findMany({
    where: {
      slaBreachedAt: null,
      firstResponseAt: null,
      closedAt: null,
      slaDueAt: { not: null, lte: now },
    },
    orderBy: { slaDueAt: "asc" },
    take: SWEEP_LIMIT,
    select: {
      id: true,
      sourceType: true,
      sourceId: true,
      ownerId: true,
      slaDueAt: true,
      firstResponseAt: true,
      slaBreachedAt: true,
      closedAt: true,
      slaPolicy: {
        select: {
          id: true,
          stage: true,
          minutes: true,
          businessHoursOnly: true,
          escalateToId: true,
          enabled: true,
        },
      },
      owner: {
        select: {
          id: true,
          /**
           * The owner's team lead is the fallback escalation target when the
           * policy names nobody.
           *
           * Scoped to CURRENT memberships: `TeamMember` keeps a row after
           * somebody leaves a team (that is what `leftAt` is for), so an
           * unscoped read can escalate to the lead of a team this person left
           * months ago — who has no idea why they are being told.
           */
          memberships: {
            where: { leftAt: null },
            select: { team: { select: { leadId: true } } },
          },
        },
      },
    },
  });

  // Re-filtered through the pure predicate rather than trusting the `where`
  // alone: the query and the rule must not be able to disagree about what
  // "breached" means, and the predicate is the one under test.
  const due = newlyBreached(candidates, now);

  let escalated = 0;
  let failed = 0;
  const leadIds: string[] = [];

  for (const lead of due) {
    // One lead's failed write must not abandon the rest of the pass: this runs
    // from the five-minute tick, and an exception here would leave every lead
    // after it unstamped until the bad row cleared. It stays unstamped itself,
    // so the next pass simply tries it again.
    try {
      const outcome = await stampBreach(lead, now);
      if (outcome === "lost-race") continue;
      leadIds.push(lead.id);
      if (outcome === "escalated") escalated += 1;
    } catch (error) {
      failed += 1;
      console.error(`[leads] could not stamp the breach on lead ${lead.id}:`, error);
    }
  }

  return { scanned: candidates.length, breached: leadIds.length, escalated, leadIds, failed };
}

type BreachCandidate = {
  id: string;
  sourceType?: string | null;
  sourceId?: string | null;
  ownerId: string | null;
  slaDueAt: Date | null;
  slaPolicy: SlaPolicyInput | null;
  owner: { memberships: Array<{ team: { leadId: string | null } }> } | null;
};

/** Stamp, announce and record one breach. */
async function stampBreach(
  lead: BreachCandidate,
  now: Date,
): Promise<"escalated" | "stamped" | "lost-race"> {
  const policy: SlaPolicyInput | null = lead.slaPolicy
    ? {
        id: lead.slaPolicy.id,
        stage: lead.slaPolicy.stage,
        minutes: lead.slaPolicy.minutes,
        businessHoursOnly: lead.slaPolicy.businessHoursOnly,
        escalateToId: lead.slaPolicy.escalateToId,
        enabled: lead.slaPolicy.enabled,
      }
    : null;

  const teamLeadId = lead.owner?.memberships.map((m) => m.team.leadId).find(Boolean) ?? null;
  const target = escalationTarget(policy, { ownerTeamLeadId: teamLeadId });

  // Conditional on the stamp still being absent, so two sweeps racing each
  // other cannot both claim the same lead. `updateMany` with the guard in
  // the WHERE is the cheap way to make this atomic without a transaction.
  const stamped = await prisma.lead.updateMany({
    where: { id: lead.id, slaBreachedAt: null },
    data: { slaBreachedAt: now, escalatedAt: target ? now : null },
  });
  if (stamped.count === 0) return "lost-race";

  /**
   * The other half of the escalation: the notice itself.
   *
   * Placed after the guarded stamp, so a sweep that lost the race announces
   * nothing, and before the audit row, so the trail records who was actually
   * told rather than who we intended to tell.
   *
   * `raiseNotification` returns its failure instead of throwing, on purpose:
   * the breach is already stamped at this point, and letting a notification
   * failure escape would abandon every remaining lead in this pass — the
   * sweep would stop stamping because the inbox was unavailable.
   */
  const recipients = await escalationRecipients(target);
  const raised = await raiseNotification(
    breachNotification({ leadId: lead.id, dueAt: lead.slaDueAt, sourceType: lead.sourceType, sourceId: lead.sourceId }),
    recipients,
  );

  await prisma.auditLog
    .create({
      data: {
        actorId: null,
        action: "lead.sla_breached",
        entityType: "Lead",
        entityId: lead.id,
        metadata: {
          ownerId: lead.ownerId,
          dueAt: lead.slaDueAt?.toISOString() ?? null,
          breachedAt: now.toISOString(),
          escalatedTo: target,
          // Null target means nobody specific owns the escalation, which the
          // Problems queue shows to every lead rather than dropping.
          escalationScope: target ? "named" : "all-leads",
          // Who was told, and whether telling them worked. Without this the
          // only record of a failed escalation is a notification that is
          // simply absent, which reads identically to one nobody opened.
          notifiedStaffIds: recipients,
          notificationsCreated: raised.created,
          notificationError: raised.error,
        },
      },
    })
    .catch(() => undefined);

  return target ? "escalated" : "stamped";
}
