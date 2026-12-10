import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who the tutor's three family notifications reach: the attendance notice, a
 * shared lesson note and the weekly report all go to the household's parents
 * and guardians, and to the student only when there is none.
 *
 * `FamilyMember.role` is free text: an import writes "Parent", and family.ts
 * reads " parent" and "GUARDIAN" as a parent too. Matching it exactly in the
 * query skipped such a parent and sent the family's notice to the child.
 */

const db = vi.hoisted(() => {
  const tx = {
    attendance: { upsert: vi.fn() },
    teachingSession: { updateMany: vi.fn() },
    tuitionPackage: { findUnique: vi.fn(), updateMany: vi.fn() },
    ledgerEntry: { createMany: vi.fn() },
    lessonNote: { upsert: vi.fn(), updateMany: vi.fn() },
    homework: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    familyMember: { findMany: vi.fn() },
    notification: { create: vi.fn(), createMany: vi.fn() },
    auditLog: { create: vi.fn() },
  };
  return {
    tx,
    prisma: {
      teachingSession: { findFirst: vi.fn(), findMany: vi.fn() },
      $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
    },
  };
});

vi.mock("@/lib/db", () => ({ prisma: db.prisma, default: db.prisma }));
vi.mock("@/lib/chat/safety", () => ({ blockersAmong: vi.fn(async () => new Set<string>()) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/studio/demo-booking", () => ({ syncDemoFromSession: vi.fn() }));
vi.mock("@/lib/money/commission-rules", () => ({ loadRules: vi.fn(async () => []) }));
vi.mock("@/lib/settings/store", () => ({ activeCancellationPolicy: vi.fn() }));
vi.mock("@/lib/integrations/runtime", () => ({ cloudinaryAccount: vi.fn(async () => ({})) }));
vi.mock("../phase14", () => ({ phase14Ready: vi.fn(async () => true) }));
vi.mock("@/lib/automation/emit", () => ({ emitLowBalance: vi.fn() }));
vi.mock("../t3-data", async (original) => ({
  ...(await original<typeof import("../t3-data")>()),
  tutorScope: vi.fn(async () => ({
    tutorId: "t-1",
    userId: "user-t",
    displayName: "Priya Menon",
    timezone: "Asia/Kolkata",
    currency: "INR",
    hourlyRate: "2500.00",
  })),
}));

const { markAttendanceAction, saveLessonNoteAction, sendParentReportAction } = await import("../t3-actions");

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

type MemberQuery = { where: { role?: { in: string[] }; leftAt?: null } };

/** Student u-1's household: the parent under test, a brother and a grandparent. */
function household(parentRole: string) {
  const rows = [
    { userId: "u-1", role: "student", leftAt: null },
    { userId: "par-1", role: parentRole, leftAt: null },
    { userId: "u-2", role: "student", leftAt: null },
    { userId: "gp-1", role: "grandparent", leftAt: null },
  ];
  // Filtered as Prisma filters it: `in` is an exact match.
  db.tx.familyMember.findMany.mockImplementation(async ({ where }: MemberQuery) =>
    rows.filter((row) => (!where.role || where.role.in.includes(row.role)) && (where.leftAt !== null || row.leftAt === null)),
  );
}

function notified(): string[] {
  return db.tx.notification.createMany.mock.calls.flatMap(([args]) =>
    (args as { data: Array<{ userId: string }> }).data.map((row) => row.userId),
  );
}

const ROLES = ["parent", "Parent", " parent", "GUARDIAN"];

beforeEach(() => {
  vi.clearAllMocks();
  db.tx.teachingSession.updateMany.mockResolvedValue({ count: 1 });
  db.tx.lessonNote.upsert.mockResolvedValue({ id: "n-1" });
  db.tx.lessonNote.updateMany.mockResolvedValue({ count: 1 });
  db.tx.homework.findFirst.mockResolvedValue(null);
});

describe("the family notifications reach a parent whatever case or spacing their role is stored in", () => {
  it.each(ROLES)("the attendance notice, with the role stored as %j", async (role) => {
    household(role);
    db.prisma.teachingSession.findFirst.mockResolvedValue({
      id: "s-1",
      status: "scheduled",
      subject: "IB Physics HL",
      scheduledAt: new Date(Date.now() - 30 * 60_000),
      durationMinutes: 60,
      packageId: "p-1",
      tutorId: "t-1",
      studentId: "u-1",
      cancelledAt: null,
      updatedAt: new Date("2026-12-01T10:00:00.000Z"),
      tutor: { userId: "user-t", hourlyRate: "2500.00", currency: "INR" },
      package: { id: "p-1", ratePerSession: "2000.00", currency: "INR", sessionsTotal: 4, sessionsUsed: 1, status: "active" },
      attendance: [],
    });

    // The tutor missed the class: the one mark that always tells the family.
    const result = await markAttendanceAction(form({ sessionId: "s-1", studentStatus: "present", tutorStatus: "absent" }));

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    expect(notified()).toEqual(["par-1"]);
  });

  it.each(ROLES)("a shared lesson note, with the role stored as %j", async (role) => {
    household(role);
    db.prisma.teachingSession.findFirst.mockResolvedValue({
      id: "s-1",
      status: "completed",
      subject: "IB Physics HL",
      studentId: "u-1",
      scheduledAt: new Date("2026-11-28T10:30:00.000Z"),
      lessonNotes: [{ id: "n-1" }],
    });

    const result = await saveLessonNoteAction(
      form({
        sessionId: "s-1",
        topicsCovered: "Projectile motion.",
        homework: "",
        homeworkDue: "",
        homeworkFiles: "[]",
        studentRating: "",
        privateNote: "",
        sharedWithParent: "on",
      }),
    );

    expect(result).toEqual({ ok: true, message: "Note updated. Shared — 1 notified. Your private note was not sent." });
    expect(notified()).toEqual(["par-1"]);
  });

  it.each(ROLES)("the weekly report, with the role stored as %j", async (role) => {
    household(role);
    db.prisma.teachingSession.findFirst.mockResolvedValue({ id: "s-1" });

    const result = await sendParentReportAction(
      form({ studentId: "u-1", body: "Six classes this week, and the vectors finally landed." }),
    );

    expect(result).toEqual({ ok: true, message: "Report sent to 1 person." });
    expect(notified()).toEqual(["par-1"]);
  });
});
