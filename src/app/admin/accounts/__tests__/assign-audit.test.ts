import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * An assignment's audit row has to name the package it created.
 *
 * `mutateAs` was given no entityId because the package's id does not exist
 * until `run` creates it, so the row stored null and never appeared in any
 * record's audit trail. The database is mocked: .env points at production.
 */

/** The assigner's capabilities: no finance unless a test grants it. */
const held = vi.hoisted(() => ({ caps: new Set<string>() }));

const db = vi.hoisted(() => {
  const tx = {
    tuitionPackage: { create: vi.fn(async () => ({ id: "pkg-1" })) },
    auditLog: { create: vi.fn(async () => ({})) },
  };
  return {
    tx,
    user: { findFirst: vi.fn(async () => ({ id: "student-1", firstName: "Asha", lastName: "Rao", username: "asha" })) },
    tutor: {
      findFirst: vi.fn(async () => ({
        id: "tutor-1",
        userId: null,
        displayName: "Dr Mehta",
        status: "active",
        approved: true,
        hourlyRate: "1000",
        currency: "INR",
        acceptingStudents: true as boolean,
      })),
    },
    $transaction: vi.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx)),
  };
});

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/chat/service", () => ({ openConversation: vi.fn() }));
vi.mock("@/lib/email-templates/send", () => ({ sendTemplatedEmail: vi.fn(async () => ({ ok: true, messageId: "m-1", status: "sent" })) }));
vi.mock("@/app/admin/_lib/access", () => ({
  requireConfirmed: vi.fn(async () => ({
    staffId: "staff-1",
    scopes: [],
    userId: "staff-user-1",
    username: "ops",
    level: "manager",
    impersonating: null,
    ip: null,
    userAgent: null,
    capabilities: held.caps,
  })),
  getStaffContext: vi.fn(),
  AccessDeniedError: class AccessDeniedError extends Error {},
  isMissingTableError: () => false,
}));

const { assignTutorAction } = await import("../actions");

beforeEach(() => {
  vi.clearAllMocks();
  held.caps = new Set(["students.edit"]);
});

describe("assignTutorAction", () => {
  it("writes the created package's id onto the audit row", async () => {
    const form = new FormData();
    form.set("studentId", "student-1");
    form.set("tutorId", "tutor-1");
    form.set("subject", "Maths");
    form.set("sessions", "10");
    form.set("validDays", "60");
    form.set("assignmentNote", "Parent asked for weekly maths support");

    const result = await assignTutorAction(form);

    expect(result).toMatchObject({ ok: true, assignmentId: "pkg-1" });
    expect(db.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "package.assign", entityType: "TuitionPackage", entityId: "pkg-1" }),
    });
  });
});

describe("assigning a tutor who has said they are full", () => {
  function fullForm(): FormData {
    const form = new FormData();
    form.set("studentId", "student-1");
    form.set("tutorId", "tutor-1");
    form.set("subject", "Maths");
    form.set("sessions", "10");
    form.set("validDays", "60");
    form.set("assignmentNote", "Parent asked for weekly maths support");
    return form;
  }

  beforeEach(() => {
    db.tutor.findFirst.mockResolvedValueOnce({
      id: "tutor-1",
      userId: null,
      displayName: "Dr Mehta",
      status: "active",
      approved: true,
      hourlyRate: "1000",
      currency: "INR",
      acceptingStudents: false,
    });
  });

  it("stops and asks, recording nothing, when the operator has not confirmed", async () => {
    const result = await assignTutorAction(fullForm());

    expect(result).toMatchObject({ ok: false, confirm: "tutor-full" });
    expect((result as { error: string }).error).toContain("Dr Mehta has marked themselves full");
    expect(db.tx.tuitionPackage.create).not.toHaveBeenCalled();
  });

  it("records it once confirmed, and the audit row says the tutor was full", async () => {
    const form = fullForm();
    form.set("confirmFull", "1");

    await expect(assignTutorAction(form)).resolves.toMatchObject({ ok: true, assignmentId: "pkg-1" });
    const audit = db.tx.auditLog.create.mock.calls[0]![0] as { data: { metadata: Record<string, unknown> } };
    expect(audit.data.metadata).toMatchObject({ tutorMarkedFull: true });
  });
});

describe("an assignment's price is finance (money.rates)", () => {
  function form(): FormData {
    const out = new FormData();
    out.set("studentId", "student-1");
    out.set("tutorId", "tutor-1");
    out.set("subject", "Maths");
    out.set("sessions", "10");
    out.set("validDays", "60");
    out.set("assignmentNote", "Parent asked for weekly maths support");
    return out;
  }

  it("assigns at the tutor's own rate without money.rates, and names no figure", async () => {
    const result = await assignTutorAction(form());

    expect(result).toMatchObject({ ok: true });
    expect(JSON.stringify(result)).not.toMatch(/1,?000|INR/);
    // Priced on the server all the same: the package carries the real rate.
    expect(db.tx.tuitionPackage.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ sessionsTotal: 10, currency: "INR" }) }),
    );
  });

  it("refuses a rate typed by somebody without money.rates", async () => {
    const typed = form();
    typed.set("ratePerSession", "500");

    const result = await assignTutorAction(typed);

    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/finance access/i) });
    expect(db.tx.tuitionPackage.create).not.toHaveBeenCalled();
  });

  it("tells finance what it costs", async () => {
    held.caps = new Set(["students.edit", "money.rates"]);

    const result = await assignTutorAction(form());

    expect(result).toMatchObject({ ok: true });
    expect(JSON.stringify(result)).toMatch(/INR/);
  });
});
