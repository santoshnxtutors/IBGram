import "server-only";

import { effectiveCapabilities } from "@/app/admin/_lib/capabilities";
import { GRANT_SELECT, LEGACY_GRANT_SELECT, ROLE_SELECT, roleOf, withRoleFallback } from "@/app/admin/_lib/role-columns";
import { prisma } from "@/lib/db";
import { isMissingColumnError, isMissingTableError } from "@/lib/db-errors";
import { pickOwner, type RoutingDecision, type RoutingStrategy } from "@/lib/leads/routing";
import { dispatchEvent } from "@/lib/notifications/event";
import { raiseNotification } from "@/lib/notify";
import { CAP_SEND, SLA_DUE_MINUTES } from "@/lib/threads/types";

/** `RoutingRule.surface` for support conversations, written by the routing console. */
export const SUPPORT_SURFACE = "support";

export type SupportWriter = { id: string; role: "student" | "tutor" | "parent" };

export type SupportRouting = {
  /** A WorkItem was written for this message. False when one was already open, or the write failed. */
  queued: boolean;
  assigneeId: string | null;
  reason: string;
};

const TITLES: Record<SupportWriter["role"], string> = {
  student: "Student wrote to IBGram support",
  tutor: "Tutor wrote to IBGram support",
  parent: "Parent wrote to IBGram support",
};

/**
 * Tell operations somebody wrote to support, and hand it to somebody.
 *
 * Both ways in call this after the message is committed: the student's
 * Messages page (`sendToSupport`) and the "Message operations" dialog
 * (`/api/threads/support`). It never throws — the message is already saved,
 * and an error here would tell the writer it failed and invite a resend.
 *
 * One open WorkItem per thread, so a burst of messages is one queue row; the
 * next message after operations closes it opens a fresh one. It is due when
 * the inbox's SLA badge turns "due", so the queue and the badge agree on when
 * the writer has waited too long.
 *
 * Who gets it is the first live `support` rule on /admin/system/routing, run
 * through the same `pickOwner` as leads, over the people who hold
 * `convos.send`: a conversation given to somebody who cannot reply in it is a
 * dead end. The assignee is seated in the thread (visibly, as staff), which
 * makes it theirs in the inbox's people filter, and told. With no rule, or
 * nobody available, the WorkItem waits unassigned — visible, not lost.
 *
 * The `support.message` event fires on every message; who hears it, and how
 * often by email, is a `NotificationRule` row with its own throttle.
 */
export async function routeSupportMessage(input: {
  threadId: string;
  writer: SupportWriter;
  body: string;
  now?: Date;
}): Promise<SupportRouting> {
  const now = input.now ?? new Date();

  let outcome: SupportRouting;
  try {
    outcome = await queue(input, now);
  } catch (caught) {
    if (!isMissingTableError(caught) && !isMissingColumnError(caught)) {
      console.error(`[support] could not queue thread ${input.threadId}:`, caught);
    }
    outcome = { queued: false, assigneeId: null, reason: "could not queue" };
  }

  await dispatchEvent({
    type: "support.message",
    subjectType: "Thread",
    subjectId: input.threadId,
    payload: {
      threadId: input.threadId,
      writerRole: input.writer.role,
      ...(input.writer.role === "tutor" ? { tutorId: input.writer.id } : { studentId: input.writer.id }),
      body: input.body,
      href: `/admin/conversations/${input.threadId}/`,
    },
  });

  return outcome;
}

async function queue(
  input: { threadId: string; writer: SupportWriter; body: string },
  now: Date,
): Promise<SupportRouting> {
  const open = await prisma.workItem.count({
    where: { type: "followup", subjectType: "Thread", subjectId: input.threadId, status: "open" },
  });
  if (open > 0) return { queued: false, assigneeId: null, reason: "already queued" };

  const decision = await decide(now);

  const item = await prisma.workItem.create({
    data: {
      type: "followup",
      title: TITLES[input.writer.role],
      notes: input.body.slice(0, 500),
      subjectType: "Thread",
      subjectId: input.threadId,
      priority: 2,
      status: "open",
      assigneeId: decision.ownerId,
      dueAt: new Date(now.getTime() + SLA_DUE_MINUTES * 60_000),
    },
    select: { id: true },
  });

  if (decision.ownerId && decision.userId) {
    await prisma.threadParticipant.createMany({
      data: [{ threadId: input.threadId, userId: decision.userId, role: "staff", invisible: false }],
      skipDuplicates: true,
    });
    // Never throws; a notice that fails to write does not unassign the work.
    await raiseNotification(
      {
        kind: "work.assigned",
        title: "A support conversation is yours to answer",
        body: input.body.slice(0, 200),
        href: `/admin/conversations/${input.threadId}/`,
        priority: "normal",
        subjectType: "WorkItem",
        subjectId: item.id,
      },
      [decision.ownerId],
    );
  }

  // Attributed to the rule, never to a person, as `ingestLead` does: nobody
  // chose this. A failed audit write must not undo a correct assignment.
  await prisma.auditLog
    .create({
      data: {
        actorId: null,
        action: decision.ownerId ? "support.routed" : "support.unrouted",
        entityType: "Thread",
        entityId: input.threadId,
        metadata: {
          workItemId: item.id,
          writerRole: input.writer.role,
          ruleId: decision.ruleId,
          strategy: decision.strategy,
          ownerId: decision.ownerId,
          reason: decision.reason,
        },
      },
    })
    .catch(() => undefined);

  return { queued: true, assigneeId: decision.ownerId, reason: decision.reason };
}

/** No rules where the routing table has not been migrated: the work waits unassigned. */
function noneIfMissing(caught: unknown): never[] {
  if (isMissingTableError(caught)) return [];
  throw caught;
}

async function decide(now: Date): Promise<RoutingDecision & { userId: string | null }> {
  const rules = await prisma.routingRule
    .findMany({
      where: { surface: SUPPORT_SURFACE, enabled: true },
      orderBy: [{ priority: "asc" }, { id: "asc" }],
    })
    .catch(noneIfMissing);
  if (rules.length === 0) {
    return { ownerId: null, userId: null, teamId: null, ruleId: null, strategy: null, reason: "no live support rule" };
  }

  const [staffRead, load, last] = await Promise.all([
    // The role decides who may answer (phase17); before that migration, the
    // same read without it (role-columns.ts).
    withRoleFallback((withRoles) =>
      prisma.staffMember.findMany({
        where: { status: "active" },
        select: {
          id: true,
          userId: true,
          level: true,
          status: true,
          onDutyUntil: true,
          queuePaused: true,
          skills: true,
          memberships: { where: { leftAt: null }, select: { teamId: true } },
          ...(withRoles ? { role: ROLE_SELECT.role } : {}),
          grants: { select: withRoles ? GRANT_SELECT : LEGACY_GRANT_SELECT },
        },
      }),
    ),
    prisma.workItem.groupBy({
      by: ["assigneeId"],
      where: { status: "open", subjectType: "Thread", assigneeId: { not: null } },
      _count: { _all: true },
    }),
    // Round-robin continues from whoever took the last support conversation.
    prisma.workItem.findFirst({
      where: { type: "followup", subjectType: "Thread", assigneeId: { not: null } },
      orderBy: { createdAt: "desc" },
      select: { assigneeId: true },
    }),
  ]);

  const staff = staffRead.result as unknown as Array<
    (typeof staffRead.result)[number] & { role?: { capabilities: string[] } | null }
  >;
  const able = staff.filter((member) =>
    effectiveCapabilities(member.level, member.grants, now, roleOf(member, staffRead.rolesReady)).has(CAP_SEND),
  );
  const open: Record<string, number> = Object.create(null);
  for (const row of load) if (row.assigneeId) open[row.assigneeId] = row._count._all;
  const cursor = last?.assigneeId ?? null;

  const decision = pickOwner({
    rules: rules.map((row) => ({
      id: row.id,
      name: row.name,
      priority: row.priority,
      enabled: row.enabled,
      // A support thread has no subject, city or value, so only a rule with no
      // facets can match; a malformed `match` reads as no facets.
      match:
        row.match && typeof row.match === "object" && !Array.isArray(row.match)
          ? (row.match as Record<string, never>)
          : {},
      strategy: row.strategy as RoutingStrategy,
      targetTeamId: row.targetTeamId,
      targetStaffId: row.targetStaffId,
    })),
    candidates: able.map((member) => ({
      id: member.id,
      status: member.status,
      onDutyUntil: member.onDutyUntil,
      queuePaused: member.queuePaused,
      skills: member.skills,
      teamIds: member.memberships.map((m) => m.teamId),
    })),
    lead: {},
    load: open,
    lastAssigned: cursor ? Object.fromEntries(rules.map((rule) => [rule.id, cursor])) : {},
    now,
  });

  return { ...decision, userId: able.find((member) => member.id === decision.ownerId)?.userId ?? null };
}
