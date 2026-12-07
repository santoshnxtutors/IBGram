import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /admin/api/demos, at the one place it can double-book a tutor.
 *
 * A demo the desk schedules is a class on both timetables from the moment it
 * is written, so it is refused where any class would be: over another class
 * the tutor or the student already has. Before, the desk wrote it regardless,
 * and the result was a real double booking with two working classrooms.
 *
 *   1. **A clash is refused, and nothing is written** — not the booking, and
 *      not a new student account whose login would then never be sent.
 *   2. **A clear time still books.** A guard that refuses everything passes
 *      every test about refusing.
 */

const db = {
  tutor: { findFirst: vi.fn() },
  user: { findUnique: vi.fn(), findFirst: vi.fn() },
  tutorAvailability: { findFirst: vi.fn() },
  teachingSession: { findMany: vi.fn() },
};

const h = {
  mutateAs: vi.fn(),
  ensureStudentAccount: vi.fn(),
  announceDemo: vi.fn(),
  capabilities: new Set<string>(["leads.manage", "students.edit"]),
};

vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("../../../_lib/admin-auth", () => ({ requireAdminRequest: () => ({ ok: true }) }));
vi.mock("../../../_lib/access", () => ({
  requireCapabilityForApi: async () => ({ userId: "staff-user", staffId: "staff-1", capabilities: h.capabilities }),
  isResponse: (value: unknown) => value instanceof Response,
  isMissingTableError: () => false,
}));
vi.mock("../../../_lib/audit", () => ({ mutateAs: h.mutateAs }));
vi.mock("@/lib/students", () => ({ ensureStudentAccount: h.ensureStudentAccount }));
vi.mock("@/lib/studio/demo-booking", () => ({ attachDemoSession: vi.fn(), announceDemo: h.announceDemo }));

const { POST } = await import("../route");

const AT = "2099-03-02T10:30:00.000Z";

function post(body: Record<string, unknown>) {
  return POST(
    new Request("http://localhost/admin/api/demos/", { method: "POST", body: JSON.stringify(body) }) as never,
  );
}

const NEW_STUDENT = {
  tutorId: "tutor-row-1",
  subject: "IB Physics HL",
  scheduledAt: AT,
  durationMinutes: 60,
  newStudentName: "Aarav Shah",
  newStudentEmail: "aarav@example.com",
};

beforeEach(() => {
  vi.clearAllMocks();
  db.tutor.findFirst.mockResolvedValue({ id: "tutor-row-1", userId: "tutor-user-1", displayName: "Priya Menon" });
  db.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
    where.id === "tutor-user-1"
      ? { email: "priya@example.com" }
      : { id: "student-1", email: "aarav@example.com", firstName: "Aarav", lastName: "Shah" },
  );
  h.capabilities = new Set(["leads.manage", "students.edit"]);
  db.user.findFirst.mockResolvedValue(null);
  db.tutorAvailability.findFirst.mockResolvedValue({ timezone: "Asia/Kolkata" });
  db.teachingSession.findMany.mockResolvedValue([]);
  h.ensureStudentAccount.mockResolvedValue({ id: "student-1", credentials: { email: "aarav@example.com", password: "x" } });
  h.mutateAs.mockResolvedValue({ id: "demo-1", sessionId: "class-1" });
  h.announceDemo.mockResolvedValue({ chatOpened: true, studentEmailed: true, tutorEmailed: true });
});

describe("POST /admin/api/demos", () => {
  it("refuses a time the tutor is already teaching, before writing anything", async () => {
    db.teachingSession.findMany.mockResolvedValue([
      {
        id: "other-class",
        scheduledAt: new Date(AT),
        durationMinutes: 60,
        status: "scheduled",
        tutorId: "tutor-row-1",
        studentId: "someone-else",
      },
    ]);

    const res = await post(NEW_STUDENT);

    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("already teaching");
    expect(h.mutateAs).not.toHaveBeenCalled();
    expect(h.ensureStudentAccount).not.toHaveBeenCalled();
  });

  it("books a clear time", async () => {
    const res = await post(NEW_STUDENT);

    expect(res.status).toBe(200);
    expect(h.mutateAs).toHaveBeenCalledTimes(1);
    expect(h.announceDemo).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "class-1" }));
  });

  it("records the account it created on the audit row", async () => {
    await post(NEW_STUDENT);
    expect(h.mutateAs.mock.calls[0]![1].metadata).toMatchObject({ createdStudentAccount: true, createdUserId: "student-1" });
  });

  it("answers 404 to a new-student booking without students.edit, creating nothing", async () => {
    h.capabilities = new Set(["leads.manage"]);
    const res = await post(NEW_STUDENT);
    expect(res.status).toBe(404);
    expect(h.ensureStudentAccount).not.toHaveBeenCalled();
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it.each([
    ["a staff member", { accountType: null, staffMember: { id: "s" }, tutorProfile: null }],
    ["a tutor", { accountType: "tutor", staffMember: null, tutorProfile: { id: "t" } }],
    ["a student who is also staff", { accountType: "student", staffMember: { id: "s" }, tutorProfile: null }],
  ])("refuses an email that belongs to %s", async (_label, owner) => {
    db.user.findFirst.mockResolvedValue(owner);
    const res = await post(NEW_STUDENT);
    expect(res.status).toBe(409);
    expect(h.ensureStudentAccount).not.toHaveBeenCalled();
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("reuses an existing student account", async () => {
    db.user.findFirst.mockResolvedValue({ accountType: "student", staffMember: null, tutorProfile: null });
    const res = await post(NEW_STUDENT);
    expect(res.status).toBe(200);
  });
});
