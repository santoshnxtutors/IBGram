import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TutorContext } from "../t2-data";

/**
 * A student with no name on their account is "Student" on the tutor's desk
 * until the tutor accepts (Decision 6: masked until the match is accepted).
 * Falling back to the email handed the tutor the student's address on a
 * request they had not taken. The backend's `fullName` / `ACCEPTED_DEMO` in
 * bookings.service.ts applies the same rule.
 */

const db = {
  demoBooking: { findMany: vi.fn() },
  demoRequest: { findMany: vi.fn() },
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn() }));

const { demoQueue } = await import("../t2-data");

const CTX = { tutorId: "tutor-row-1", userId: "tutor-user-1" } as TutorContext;
const NAMELESS = { firstName: null, lastName: null, email: "nameless@example.com" };

function booking(id: string, status: string) {
  return {
    id,
    subject: "Physics HL",
    scheduledAt: new Date("2026-12-12T10:00:00.000Z"),
    status,
    notes: null,
    createdAt: new Date("2026-12-09T10:00:00.000Z"),
    meetLink: null,
    student: NAMELESS,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.demoBooking.findMany.mockResolvedValue([booking("b-requested", "requested"), booking("b-confirmed", "confirmed")]);
  db.demoRequest.findMany.mockResolvedValue([
    {
      id: "ask-1",
      subject: "Physics HL",
      preferredAt: new Date("2026-12-12T10:00:00.000Z"),
      notes: null,
      createdAt: new Date("2026-12-09T10:00:00.000Z"),
      student: NAMELESS,
    },
  ]);
});

describe("demoQueue: a student with no name", () => {
  it("is 'Student' on a request and an unbooked ask, and shows the email only once accepted", async () => {
    const { waiting, upcoming, unbooked } = await demoQueue(CTX);

    expect(waiting.map((row) => row.studentName)).toEqual(["Student"]);
    expect(unbooked.map((row) => row.studentName)).toEqual(["Student"]);
    expect(upcoming.map((row) => row.studentName)).toEqual(["nameless@example.com"]);
  });

  it("does not read the email of a student behind an unbooked ask", async () => {
    await demoQueue(CTX);

    expect(db.demoRequest.findMany.mock.calls[0]![0].select.student).toEqual({
      select: { firstName: true, lastName: true },
    });
  });
});
