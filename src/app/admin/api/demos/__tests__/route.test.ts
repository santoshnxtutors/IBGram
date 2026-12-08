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
  user: { findUnique: vi.fn(), findFirst: vi.fn(), findUniqueOrThrow: vi.fn() },
  tutorAvailability: { findFirst: vi.fn() },
  teachingSession: { findMany: vi.fn() },
};

const h = {
  mutateAs: vi.fn(),
  ensureStudentAccount: vi.fn(),
  attachDemoSession: vi.fn(),
  announceDemo: vi.fn(),
  capabilities: new Set<string>(["leads.manage", "access.manage"]),
};

vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("../../../_lib/admin-auth", () => ({ requireAdminRequest: () => ({ ok: true }) }));
// The real gate's answers: 404 without the capability, 422 when a
// reason-gated one (access.manage) comes without a reason.
vi.mock("../../../_lib/access", () => ({
  requireCapabilityForApi: async (capability: string, options: { reason?: string } = {}) => {
    if (!h.capabilities.has(capability)) return new Response(JSON.stringify({ error: "Not found." }), { status: 404 });
    if (capability === "access.manage" && (options.reason?.trim().length ?? 0) < 8) {
      return new Response(JSON.stringify({ error: "Write a reason of at least 8 characters." }), { status: 422 });
    }
    return { userId: "staff-user", staffId: "staff-1", capabilities: h.capabilities, scopes: [] };
  },
  isResponse: (value: unknown) => value instanceof Response,
  isMissingTableError: () => false,
}));
vi.mock("../../../_lib/audit", () => ({ mutateAs: h.mutateAs }));
vi.mock("@/lib/students", () => ({ ensureStudentAccount: h.ensureStudentAccount }));
vi.mock("@/lib/studio/demo-booking", () => ({ attachDemoSession: h.attachDemoSession, announceDemo: h.announceDemo }));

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
  reason: "Parent asked by phone, no account yet",
};

const STUDENT = { id: "student-1", email: "aarav@example.com", firstName: "Aarav", lastName: "Shah" };

/** The transaction client `run` is handed: the account is minted through it. */
const tx = {
  user: { findUniqueOrThrow: vi.fn(async () => STUDENT) },
  demoBooking: { create: vi.fn(async () => ({ id: "demo-1" })) },
  demoRequest: { create: vi.fn(async () => ({})) },
};

beforeEach(() => {
  vi.clearAllMocks();
  db.tutor.findFirst.mockResolvedValue({ id: "tutor-row-1", userId: "tutor-user-1", displayName: "Priya Menon" });
  db.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
    where.id === "tutor-user-1" ? { email: "priya@example.com" } : STUDENT,
  );
  db.user.findUniqueOrThrow.mockResolvedValue(STUDENT);
  h.capabilities = new Set(["leads.manage", "access.manage"]);
  db.user.findFirst.mockResolvedValue(null);
  db.tutorAvailability.findFirst.mockResolvedValue({ timezone: "Asia/Kolkata" });
  db.teachingSession.findMany.mockResolvedValue([]);
  h.ensureStudentAccount.mockResolvedValue({ id: "student-1", credentials: { email: "aarav@example.com", password: "x" } });
  // Runs `run` against the transaction client, the way the real mutateAs does.
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (client: typeof tx) => Promise<unknown> }) => input.run(tx));
  h.attachDemoSession.mockResolvedValue("class-1");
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

  it("asks before booking a tutor who marked themselves full, and books once confirmed", async () => {
    db.tutor.findFirst.mockResolvedValue({
      id: "tutor-row-1",
      userId: "tutor-user-1",
      displayName: "Priya Menon",
      acceptingStudents: false,
    });

    const asked = await post(NEW_STUDENT);
    expect(asked.status).toBe(409);
    expect(await asked.json()).toMatchObject({ confirm: "tutor-full" });
    expect(h.mutateAs).not.toHaveBeenCalled();

    expect((await post({ ...NEW_STUDENT, confirmFull: true })).status).toBe(200);
  });

  it("books a clear time", async () => {
    const res = await post(NEW_STUDENT);

    expect(res.status).toBe(200);
    expect(h.mutateAs).toHaveBeenCalledTimes(1);
    expect(h.announceDemo).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "class-1" }));
  });

  it("mints the login inside the audited transaction, and records it with the reason", async () => {
    const res = await post(NEW_STUDENT);

    expect(res.status).toBe(200);
    expect((await res.json()).accountCreated).toBe(true);
    // Through the transaction client, so a failed booking leaves no account.
    expect(h.ensureStudentAccount).toHaveBeenCalledWith("aarav@example.com", "Aarav Shah", tx);
    const input = h.mutateAs.mock.calls[0]![1];
    expect(input.reason).toBe(NEW_STUDENT.reason);
    // `run`'s result is the audit row's after-state: it names the account,
    // and never carries the password the student is emailed.
    const after = await h.mutateAs.mock.results[0]!.value;
    expect(after).toMatchObject({ id: "demo-1", studentId: "student-1", createdStudentAccount: true });
    expect(JSON.stringify(after)).not.toContain('"password"');
    expect(h.announceDemo).toHaveBeenCalledWith(
      expect.objectContaining({ credentials: { email: "aarav@example.com", password: "x" } }),
    );
  });

  it("creates nothing when the booking's transaction fails", async () => {
    h.mutateAs.mockRejectedValue(new Error("insert failed"));
    await expect(post(NEW_STUDENT)).rejects.toThrow("insert failed");
    expect(h.ensureStudentAccount).not.toHaveBeenCalled();
    expect(h.announceDemo).not.toHaveBeenCalled();
  });

  it("answers 404 to a new-student booking without access.manage, creating nothing", async () => {
    h.capabilities = new Set(["leads.manage", "students.edit"]);
    const res = await post(NEW_STUDENT);
    expect(res.status).toBe(404);
    expect(h.ensureStudentAccount).not.toHaveBeenCalled();
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("answers 422 to a new-student booking without a reason, creating nothing", async () => {
    const res = await post({ ...NEW_STUDENT, reason: "x" });
    expect(res.status).toBe(422);
    expect(h.ensureStudentAccount).not.toHaveBeenCalled();
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("refuses a studentId that is not a live student account", async () => {
    const { tutorId, subject, scheduledAt, durationMinutes } = NEW_STUDENT;
    const res = await post({ tutorId, subject, scheduledAt, durationMinutes, studentId: "tutor-or-staff" });
    expect(res.status).toBe(404);
    expect(db.user.findFirst.mock.calls[0]![0].where).toEqual({
      id: "tutor-or-staff",
      accountType: "student",
      deletedAt: null,
    });
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("books an existing student on leads.manage alone, with no reason", async () => {
    h.capabilities = new Set(["leads.manage"]);
    db.user.findFirst.mockResolvedValue(STUDENT);
    const { tutorId, subject, scheduledAt, durationMinutes } = NEW_STUDENT;
    const res = await post({ tutorId, subject, scheduledAt, durationMinutes, studentId: "student-1" });
    expect(res.status).toBe(200);
    expect(h.ensureStudentAccount).not.toHaveBeenCalled();
    expect(h.mutateAs.mock.calls[0]![1].reason).toBeUndefined();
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
