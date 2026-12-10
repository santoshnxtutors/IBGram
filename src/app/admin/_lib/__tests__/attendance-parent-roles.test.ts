import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The console's attendance notice goes to the family's parents and guardians.
 *
 * `FamilyMember.role` is free text and an import writes "Parent". Matched
 * exactly in the query, a household whose only parent was imported had the
 * notice sent to the child instead. The household mock filters as Prisma
 * does: `in` is an exact match, and a filter it does not read is refused.
 */

type Member = { familyId: string; userId: string; role: string; leftAt: Date | null };
type Where = { leftAt?: null; role?: { in: string[] }; family?: { members: { some: { userId: string; leftAt: null } } } };

const h = vi.hoisted(() => ({
  ctx: { userId: "u-staff", staffId: "st-1" },
  members: [] as Member[],
  /** Who `notification.createMany` wrote a row for, in order. */
  notified: [] as string[],
}));

const db = vi.hoisted(() => ({
  teachingSession: {
    findUnique: async () => ({
      id: "s-1",
      status: "scheduled",
      subject: "Physics HL",
      scheduledAt: new Date("2026-04-10T07:00:00Z"),
      durationMinutes: 60,
      packageId: null,
      tutorId: "tut-1",
      studentId: "u-student",
      tutor: { userId: "u-tutor", hourlyRate: "2000", currency: "INR", displayName: "Vikram" },
      package: null,
      attendance: [],
    }),
    updateMany: async () => ({ count: 1 }),
  },
  attendance: { upsert: async () => ({}) },
  familyMember: {
    findMany: async ({ where }: { where: Where }) => {
      for (const key of Object.keys(where)) {
        if (!["leftAt", "role", "family"].includes(key)) throw new Error(`unread filter ${key}`);
      }
      const some = where.family?.members.some;
      return h.members.filter(
        (m) =>
          (where.leftAt !== null || m.leftAt === null) &&
          (!where.role || where.role.in.includes(m.role)) &&
          (!some || h.members.some((o) => o.familyId === m.familyId && o.userId === some.userId && o.leftAt === null)),
      );
    },
  },
  notification: {
    createMany: async ({ data }: { data: Array<{ userId: string }> }) => {
      h.notified.push(...data.map((row) => row.userId));
      return { count: data.length };
    },
  },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("../access", () => ({
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
  can: async () => false,
  requireCapability: async () => h.ctx,
  requireConfirmed: async () => h.ctx,
}));
vi.mock("../audit", () => ({
  AuditRequiredError: class extends Error {},
  mutateAs: async (_ctx: unknown, spec: { run: (tx: unknown) => Promise<unknown> }) => spec.run(db),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("../commission-admin", () => ({ loadRules: async () => [] }));
vi.mock("@/lib/admin/schema-ready", () => ({ columnReady: async () => false }));
vi.mock("@/lib/studio/demo-booking", () => ({ syncDemoFromSession: async () => {} }));
vi.mock("@/lib/automation/emit", () => ({ classAudience: async () => [], emitLowBalance: async () => {} }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: async () => ({}) }));

const { markAttendanceAction } = await import("../session-actions");

const LEFT = new Date("2026-03-01T00:00:00Z");

/** The tutor was absent: the family is told the class was not charged. */
function markForm(): FormData {
  const form = new FormData();
  form.set("sessionId", "s-1");
  form.set("tutorStatus", "absent");
  form.set("studentStatus", "present");
  form.set("note", "");
  form.set("reason", "tutor rang in sick");
  return form;
}

function household(parentRole: string): Member[] {
  return [
    { familyId: "fam-1", userId: "u-student", role: "student", leftAt: null },
    { familyId: "fam-1", userId: "u-parent", role: parentRole, leftAt: null },
    { familyId: "fam-1", userId: "u-gone", role: "Parent", leftAt: LEFT },
    { familyId: "fam-1", userId: "u-sib", role: "Student", leftAt: null },
    { familyId: "fam-1", userId: "u-gran", role: "grandparent", leftAt: null },
    { familyId: "fam-2", userId: "u-other", role: "parent", leftAt: null },
  ];
}

beforeEach(() => {
  h.members = [];
  h.notified = [];
});

describe("the attendance notice from the console", () => {
  it.each(["parent", "Parent", " parent", "GUARDIAN"])("tells a parent stored as %j, and only them", async (role) => {
    h.members = household(role);

    const result = await markAttendanceAction(markForm());

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    expect(h.notified).toEqual(["u-parent"]);
  });

  it("tells the student when the household has no current parent", async () => {
    h.members = household("grandparent");

    await markAttendanceAction(markForm());

    expect(h.notified).toEqual(["u-student"]);
  });
});
