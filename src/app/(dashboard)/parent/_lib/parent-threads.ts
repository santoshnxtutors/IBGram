import "server-only";

import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";

import { blockRefusalAmong } from "@/lib/chat/safety";
import { prisma } from "@/lib/db";
import { chatParents, type FamilyRow, type ParentScopeKey } from "@/lib/student/family";
import { canOpen, isMissingSchema } from "@/lib/student/payments";
import { SEND_REFUSAL_MESSAGES, sendRefusal } from "@/lib/threads/types";

import {
  arrange,
  PARENT_THREAD_KIND,
  PARENT_TUTOR_CONTEXT,
  parentThreadContextId,
  parseParentThreadContext,
  threadKey,
  type Pair,
  type ParentLine,
  type ParentThreadKey,
  type Side,
  type Startable,
} from "./thread-rules";

/**
 * Parent-tutor threads (TT-4): a parent writes to the people teaching their
 * child, and the tutor answers, once the child has shared their messages with
 * that parent — the `chat` scope on the family grant, the one consent this
 * product has for a parent in a child's conversations.
 *
 * Every read and the send path ask the same two questions: does `chatParents`
 * (the family rules, read from the child's side) name this parent, and has
 * this tutor taught this child a class that was not cancelled.
 */

const TUTORS = 10;
const STUDENTS = 60;
const THREADS = 40;
const MESSAGES = 30;

export type ParentDesk =
  | { state: "ready"; now: number; lines: ParentLine[]; startable: Startable[] }
  | { state: "not-shared" }
  | { state: "not-migrated" };

/** The thread's id, from the three people, so two first messages at once land in one thread. */
export function parentThreadId(key: ParentThreadKey): string {
  const digest = createHash("sha256").update(`${key.parentId}:${key.tutorUserId}:${key.childId}`).digest("base64url");
  return `ptt_${digest.slice(0, 24)}`;
}

const THREAD_SELECT = {
  id: true,
  status: true,
  contextId: true,
  participants: {
    where: { leftAt: null, invisible: false },
    select: { userId: true, user: { select: { firstName: true, lastName: true } } },
  },
  messages: {
    where: { deletedAt: null },
    orderBy: { createdAt: "desc" },
    take: MESSAGES,
    select: { id: true, senderId: true, body: true, createdAt: true },
  },
} satisfies Prisma.ThreadSelect;

const fullName = (user: { firstName: string | null; lastName: string | null }) =>
  [user.firstName, user.lastName].filter(Boolean).join(" ").trim();

/** Every household these children are in, shaped for the family rules. */
async function familiesOf(childIds: readonly string[]): Promise<FamilyRow[]> {
  if (childIds.length === 0) return [];
  const rows = await prisma.family.findMany({
    where: { members: { some: { userId: { in: [...childIds] } } } },
    take: 100,
    select: {
      id: true,
      name: true,
      members: {
        select: {
          familyId: true,
          userId: true,
          role: true,
          permissions: true,
          joinedAt: true,
          leftAt: true,
          user: { select: { firstName: true, lastName: true } },
        },
      },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    members: row.members.map((member) => ({
      familyId: member.familyId,
      userId: member.userId,
      role: member.role,
      // Unknown on purpose; `sanitiseParentPermissions` decides what it means.
      permissions: member.permissions as Readonly<Record<string, unknown>> | null,
      joinedAt: member.joinedAt,
      leftAt: member.leftAt,
      displayName: fullName(member.user) || null,
    })),
  }));
}

function namesFrom(families: readonly FamilyRow[], threads: ReadonlyArray<Prisma.ThreadGetPayload<{ select: typeof THREAD_SELECT }>>) {
  const names = new Map<string, string>();
  for (const family of families) for (const member of family.members) if (member.displayName) names.set(member.userId, member.displayName);
  for (const thread of threads) {
    for (const person of thread.participants) {
      const name = fullName(person.user);
      if (name && !names.has(person.userId)) names.set(person.userId, name);
    }
  }
  return names;
}

/**
 * What a parent sees for one child: a thread per tutor they have written to,
 * and the child's other tutors to start one with. Refuses on its own when the
 * grant lacks `chat`, rather than trusting the page to have asked.
 */
export async function parentDesk(
  parentId: string,
  child: { studentId: string; name: string | null; allowed: readonly ParentScopeKey[] },
): Promise<ParentDesk> {
  if (!canOpen(child, ["chat"])) return { state: "not-shared" };
  const now = new Date();
  const childId = child.studentId;
  const childName = child.name ?? "your child";

  try {
    const [recent, threads] = await Promise.all([
      prisma.teachingSession.groupBy({
        by: ["tutorId"],
        where: { studentId: childId, status: { not: "cancelled" } },
        _max: { scheduledAt: true },
        orderBy: { _max: { scheduledAt: "desc" } },
        take: TUTORS,
      }),
      prisma.thread.findMany({
        where: {
          kind: PARENT_THREAD_KIND,
          contextType: PARENT_TUTOR_CONTEXT,
          contextId: { startsWith: `${childId}:` },
          participants: { some: { userId: parentId, leftAt: null } },
        },
        orderBy: { lastMessageAt: "desc" },
        take: THREADS,
        select: THREAD_SELECT,
      }),
    ]);
    const tutors = recent.length
      ? await prisma.tutor.findMany({
          where: { id: { in: recent.map((row) => row.tutorId) }, deletedAt: null, userId: { not: null } },
          select: { userId: true, displayName: true },
        })
      : [];

    const pairs: Pair[] = tutors.flatMap((tutor) => {
      const key = tutor.userId ? threadKey("parent", parentId, tutor.userId, childId) : null;
      return key ? [{ key, otherName: tutor.displayName, childName }] : [];
    });
    const names = namesFrom([], threads);
    names.set(childId, childName);
    return { state: "ready", now: now.getTime(), ...arrange(parentId, "parent", pairs, threads, names) };
  } catch (error) {
    if (isMissingSchema(error)) return { state: "not-migrated" };
    throw error;
  }
}

/**
 * What a tutor sees: their threads with parents, and the parents of their
 * recent students who may be written to.
 */
export async function tutorDesk(tutorUserId: string): Promise<ParentDesk> {
  const now = new Date();
  try {
    const tutor = await prisma.tutor.findUnique({ where: { userId: tutorUserId }, select: { id: true } });
    if (!tutor) return { state: "ready", now: now.getTime(), lines: [], startable: [] };

    const [recent, threads] = await Promise.all([
      prisma.teachingSession.groupBy({
        by: ["studentId"],
        where: { tutorId: tutor.id, studentId: { not: null }, status: { not: "cancelled" } },
        _max: { scheduledAt: true },
        orderBy: { _max: { scheduledAt: "desc" } },
        take: STUDENTS,
      }),
      prisma.thread.findMany({
        where: {
          kind: PARENT_THREAD_KIND,
          contextType: PARENT_TUTOR_CONTEXT,
          participants: { some: { userId: tutorUserId, role: "tutor", leftAt: null } },
        },
        orderBy: { lastMessageAt: "desc" },
        take: THREADS,
        select: THREAD_SELECT,
      }),
    ]);

    // A thread's child counts as taught: the thread was only opened after the
    // send path checked it, and the send path checks it again on every reply.
    const children = new Set<string>();
    for (const row of recent) if (row.studentId) children.add(row.studentId);
    for (const thread of threads) {
      const key = parseParentThreadContext(thread.contextId);
      if (key) children.add(key.childId);
    }

    const families = await familiesOf([...children]);
    const names = namesFrom(families, threads);
    const pairs: Pair[] = [...children].flatMap((childId) =>
      chatParents(families, childId, now).flatMap((parent) => {
        const key = threadKey("tutor", tutorUserId, parent.userId, childId);
        return key
          ? [{ key, otherName: parent.name ?? "A parent", childName: names.get(childId) ?? "a student" }]
          : [];
      }),
    );
    return { state: "ready", now: now.getTime(), ...arrange(tutorUserId, "tutor", pairs, threads, names) };
  } catch (error) {
    if (isMissingSchema(error)) return { state: "not-migrated" };
    throw error;
  }
}

/** The one rule both sides send under, read fresh on every message. */
async function pairAllowed(key: ParentThreadKey, now: Date): Promise<boolean> {
  const [families, taught] = await Promise.all([
    familiesOf([key.childId]),
    prisma.teachingSession.findFirst({
      where: { studentId: key.childId, status: { not: "cancelled" }, tutor: { userId: key.tutorUserId, deletedAt: null } },
      select: { id: true },
    }),
  ]);
  return Boolean(taught) && chatParents(families, key.childId, now).some((parent) => parent.userId === key.parentId);
}

export type PostResult = { ok: true; messageId: string; childId: string } | { ok: false; error: string };

/** One answer for a stranger, a lapsed grant and an id that is nobody's: nothing to probe with. */
export const NOT_OPEN = "You cannot message this person about this child. Messaging needs the child's permission and a class with this tutor.";

export async function postParentMessage(input: {
  senderId: string;
  side: Side;
  otherId: string;
  childId: string;
  body: string;
  now: Date;
}): Promise<PostResult> {
  const key = threadKey(input.side, input.senderId, input.otherId, input.childId);
  if (!key) return { ok: false, error: NOT_OPEN };

  try {
    if (!(await pairAllowed(key, input.now))) return { ok: false, error: NOT_OPEN };
    const blocked = await blockRefusalAmong(input.senderId, [input.otherId]);
    if (blocked) return { ok: false, error: blocked.error };

    const id = parentThreadId(key);
    return await prisma.$transaction(async (tx) => {
      await tx.thread.upsert({
        where: { id },
        create: { id, kind: PARENT_THREAD_KIND, contextType: PARENT_TUTOR_CONTEXT, contextId: parentThreadContextId(key) },
        update: {},
      });
      await tx.threadParticipant.createMany({
        data: [
          { threadId: id, userId: key.parentId, role: "parent" },
          { threadId: id, userId: key.tutorUserId, role: "tutor" },
        ],
        skipDuplicates: true,
      });
      const thread = await tx.thread.findUniqueOrThrow({
        where: { id },
        select: { kind: true, status: true, participants: { select: { userId: true, role: true, invisible: true, leftAt: true } } },
      });
      const refusal = sendRefusal(thread, thread.participants, { kind: "user", userId: input.senderId });
      if (refusal) return { ok: false as const, error: SEND_REFUSAL_MESSAGES[refusal] };

      const message = await tx.message.create({
        data: { threadId: id, senderId: input.senderId, body: input.body, kind: "text" },
        select: { id: true },
      });
      await tx.thread.update({ where: { id }, data: { lastMessageAt: input.now } });
      await tx.threadParticipant.update({
        where: { threadId_userId: { threadId: id, userId: input.senderId } },
        data: { lastReadAt: input.now },
      });
      return { ok: true as const, messageId: message.id, childId: key.childId };
    });
  } catch (error) {
    if (isMissingSchema(error)) return { ok: false, error: "Messages between parents and tutors are not switched on yet." };
    throw error;
  }
}
