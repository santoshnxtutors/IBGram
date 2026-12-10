import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A rule for the `parent` audience reaches every parent and guardian.
 *
 * `FamilyMember.role` is free text: an import writes "Parent", and family.ts
 * reads " parent" and "GUARDIAN" as a parent too. Matching the role exactly in
 * the query left those parents out of every parent notification, named or
 * broadcast.
 */

vi.mock("server-only", () => ({}));

const db = vi.hoisted(() => ({
  notificationRule: { findMany: vi.fn() },
  notificationPreference: { findMany: vi.fn() },
  notification: { createMany: vi.fn() },
  emailTemplate: { findFirst: vi.fn() },
  outboundMessage: { create: vi.fn(), createMany: vi.fn(), groupBy: vi.fn() },
  familyMember: { groupBy: vi.fn(), findMany: vi.fn() },
  user: { findMany: vi.fn() },
}));
const send = vi.hoisted(() => ({ sendGuardedEmail: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("../send", () => send);

const { dispatchEvent } = await import("../event");

const LEFT = new Date("2026-11-07T10:00:00.000Z");

type Member = { familyId: string; userId: string; role: string; leftAt: Date | null; deleted?: boolean };

/** Every place in the households, as the table holds it, oldest first. */
const BASE: Member[] = [
  { familyId: "fam-1", userId: "stu-1", role: "student", leftAt: null },
  { familyId: "fam-1", userId: "par-a", role: "parent", leftAt: null },
  { familyId: "fam-1", userId: "par-b", role: "Parent", leftAt: null },
  { familyId: "fam-1", userId: "par-c", role: " parent", leftAt: null },
  { familyId: "fam-1", userId: "par-d", role: "GUARDIAN", leftAt: null },
  { familyId: "fam-1", userId: "par-e", role: "Parent", leftAt: LEFT },
  { familyId: "fam-1", userId: "par-f", role: "parent", leftAt: null, deleted: true },
  { familyId: "fam-1", userId: "gp-1", role: "grandparent", leftAt: null },
];
let members: Member[] = BASE;
const MEMBERS = BASE;

const userOf = (m: Member) => ({
  id: m.userId,
  email: `${m.userId}@example.com`,
  firstName: m.userId,
  lastName: null,
  deletedAt: m.deleted ? LEFT : null,
});

type MemberWhere = { role?: { in: string[] }; leftAt?: null; userId?: { in: string[] } };
type MemberQuery = { where: MemberWhere; take?: number };
type UserQuery = { where: { deletedAt?: null; familyMemberships?: { some: MemberWhere } }; take?: number };

/** Filtered as Prisma filters it: `in` is an exact match. Anything else is refused, so a new filter cannot pass unread. */
function matches(m: Member, where: MemberWhere): boolean {
  for (const key of Object.keys(where)) if (!["role", "leftAt", "userId"].includes(key)) throw new Error(`unread filter ${key}`);
  return (
    (!where.role || where.role.in.includes(m.role)) &&
    (where.leftAt !== null || m.leftAt === null) &&
    (!where.userId || where.userId.in.includes(m.userId))
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  members = BASE;
  send.sendGuardedEmail.mockResolvedValue({ ok: true });
  db.outboundMessage.groupBy.mockResolvedValue([]);
  db.notificationRule.findMany.mockResolvedValue([
    {
      id: "rule-parent",
      eventType: "class.cancelled",
      audience: "parent",
      audienceRef: "",
      channels: ["inapp"],
      templateKey: null,
      throttleMinutes: 0,
      dryRun: false,
    },
  ]);
  db.notificationPreference.findMany.mockResolvedValue([]);
  db.notification.createMany.mockImplementation(async ({ data }: { data: unknown[] }) => ({ count: data.length }));
  db.emailTemplate.findFirst.mockResolvedValue(null);
  db.familyMember.groupBy.mockImplementation(async () => [...new Set(members.map((m) => m.role))].map((role) => ({ role })));
  db.familyMember.findMany.mockImplementation(async ({ where, take }: MemberQuery) =>
    members
      .filter((m) => matches(m, where))
      .slice(0, take)
      .map((m) => ({ role: m.role, user: userOf(m) })),
  );
  // One row per person, in signup order (first appearance here).
  db.user.findMany.mockImplementation(async ({ where, take }: UserQuery) =>
    [...new Map(members.map((m) => [m.userId, m] as const)).values()]
      .filter((person) => where.deletedAt !== null || !person.deleted)
      .filter((person) => {
        const some = where.familyMemberships?.some;
        return !some || members.some((m) => m.userId === person.userId && matches(m, some));
      })
      .slice(0, take)
      .map((person) => ({ id: person.userId, email: `${person.userId}@example.com`, firstName: person.userId, lastName: null })),
  );
});

function notified(): string[] {
  return db.notification.createMany.mock.calls.flatMap(([args]) => (args as { data: Array<{ userId: string }> }).data.map((row) => row.userId));
}

const CURRENT_PARENTS = ["par-a", "par-b", "par-c", "par-d"];

describe("the parent audience", () => {
  it("reaches a parent whose role is stored as \"Parent\", \" parent\" or \"GUARDIAN\" when the event names them", async () => {
    const result = await dispatchEvent({
      type: "class.cancelled",
      subjectType: "TeachingSession",
      subjectId: "s-1",
      payload: { userIds: MEMBERS.map((m) => m.userId) },
    });

    expect(result.error).toBeNull();
    expect(notified()).toEqual(CURRENT_PARENTS);
  });

  it("reaches them on a broadcast too, and fills the pool with parents only", async () => {
    db.notificationRule.findMany.mockResolvedValue([
      {
        id: "rule-broadcast",
        eventType: "broadcast.sent",
        audience: "parent",
        audienceRef: "",
        channels: ["inapp"],
        templateKey: null,
        throttleMinutes: 0,
        dryRun: false,
      },
    ]);

    const result = await dispatchEvent({ type: "broadcast.sent", subjectType: "Broadcast", subjectId: "b-1", payload: {} });

    expect(result.error).toBeNull();
    expect(notified()).toEqual(CURRENT_PARENTS);
    // The pool is capped in the query, so a student or a grandparent there
    // would take a parent's place.
    const asked = (db.user.findMany.mock.calls[0]![0] as UserQuery).where.familyMemberships!.some.role!.in;
    expect([...asked].sort()).toEqual([" parent", "GUARDIAN", "Parent", "parent"]);
    expect(db.familyMember.groupBy).toHaveBeenCalledTimes(1);
  });
});

function parentRule(eventType: string) {
  db.notificationRule.findMany.mockResolvedValue([
    {
      id: `rule-${eventType}`,
      eventType,
      audience: "parent",
      audienceRef: "",
      channels: ["inapp", "email"],
      templateKey: null,
      throttleMinutes: 0,
      dryRun: false,
    },
  ]);
}

function emailed(): string[] {
  return send.sendGuardedEmail.mock.calls.map(([args]) => (args as { to: string }).to);
}

/**
 * `householdFor` makes one household per child, so a parent of two children
 * has two current rows, often spelled differently ("parent", and "Parent" from
 * an import). They are one person and hear once.
 */
describe("a parent in two households", () => {
  const TWO_HOUSEHOLDS: Member[] = [
    { familyId: "fam-1", userId: "stu-1", role: "student", leftAt: null },
    { familyId: "fam-1", userId: "par-a", role: "parent", leftAt: null },
    { familyId: "fam-2", userId: "stu-2", role: "student", leftAt: null },
    { familyId: "fam-2", userId: "par-a", role: "Parent", leftAt: null },
    { familyId: "fam-2", userId: "par-b", role: "GUARDIAN", leftAt: null },
    { familyId: "fam-3", userId: "par-b", role: "guardian", leftAt: null },
  ];

  it("gets one in-app row and one email when the event names them", async () => {
    members = TWO_HOUSEHOLDS;
    parentRule("class.cancelled");

    const result = await dispatchEvent({
      type: "class.cancelled",
      subjectType: "TeachingSession",
      subjectId: "s-1",
      payload: { userIds: ["stu-1", "par-a", "par-b"] },
    });

    expect(result.error).toBeNull();
    expect(result.recipients).toBe(2);
    expect(notified()).toEqual(["par-a", "par-b"]);
    expect(emailed()).toEqual(["par-a@example.com", "par-b@example.com"]);
  });

  it("gets one of each on a broadcast, and takes one place in the pool", async () => {
    members = TWO_HOUSEHOLDS;
    parentRule("broadcast.sent");

    const result = await dispatchEvent({ type: "broadcast.sent", subjectType: "Broadcast", subjectId: "b-1", payload: {} });

    expect(result.error).toBeNull();
    expect(result.recipients).toBe(2);
    expect(notified()).toEqual(["par-a", "par-b"]);
    expect(emailed()).toEqual(["par-a@example.com", "par-b@example.com"]);
  });
});

/**
 * The full-table `groupBy` exists for the open audience, where the pool is cut
 * in the query. A named event (every class event) reads only the people it
 * names and filters them here.
 */
describe("a named parent audience", () => {
  it("runs no groupBy and puts no role in the query", async () => {
    await dispatchEvent({
      type: "class.cancelled",
      subjectType: "TeachingSession",
      subjectId: "s-1",
      payload: { userIds: MEMBERS.map((m) => m.userId) },
    });

    expect(notified()).toEqual(CURRENT_PARENTS);
    expect(db.familyMember.groupBy).not.toHaveBeenCalled();
    expect((db.familyMember.findMany.mock.calls[0]![0] as MemberQuery).where.role).toBeUndefined();
  });

  it("cuts the pool after the role filter, so named students cannot take a parent's place", async () => {
    const students: Member[] = Array.from({ length: 2_050 }, (_, i) => ({
      familyId: `fam-${i}`,
      userId: `stu-${i}`,
      role: "student",
      leftAt: null,
    }));
    members = [...students, { familyId: "fam-0", userId: "par-z", role: "Parent", leftAt: null }];

    const result = await dispatchEvent({
      type: "class.cancelled",
      subjectType: "TeachingSession",
      subjectId: "s-1",
      payload: { userIds: members.map((m) => m.userId) },
    });

    expect(result.error).toBeNull();
    expect(notified()).toEqual(["par-z"]);
  });
});
