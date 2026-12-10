// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The name a tutor sees on a demo request.
 *
 * With no first or last name on the account, `fullName` fell back to the
 * email — so a tutor saw the student's address on a request they had not
 * accepted (Decision 6: masked until a match is accepted). The neutral word
 * replaces it until the tutor confirms; after that the match is made.
 */

const db = { demoBooking: { findMany: vi.fn() } };

vi.mock("../../../lib/prisma", () => ({ prisma: db }));
vi.mock("../../../config/env", () => ({ getEnv: () => ({ NEXT_PUBLIC_SITE_URL: "https://www.ibgram.com/" }) }));
vi.mock("../../../lib/mail", () => ({ sendMail: vi.fn(), emailLayout: (_t: string, body: string) => body }));
vi.mock("../../../lib/google-calendar", () => ({ createDemoMeeting: vi.fn(), cancelDemoMeeting: vi.fn() }));

const { listMyBookings } = await import("../bookings.service");

const NAMELESS = { id: "student-1", firstName: null, lastName: null, email: "child@example.com", avatarUrl: null };
const TUTOR = { id: "tutor-user-1", firstName: "Priya", lastName: null, email: "priya@example.com", avatarUrl: null };

const booking = (status: string) => ({
  id: `demo-${status}`,
  subject: "IB Physics HL",
  scheduledAt: new Date("2099-03-02T10:30:00.000Z"),
  status,
  notes: null,
  meetLink: null,
  studentId: NAMELESS.id,
  tutorId: TUTOR.id,
  createdAt: new Date("2099-03-01T10:30:00.000Z"),
  student: NAMELESS,
  tutor: TUTOR,
});

beforeEach(() => db.demoBooking.findMany.mockReset());

describe("a nameless student on the tutor's demo list", () => {
  it("is 'Student', never the email, until the tutor accepts", async () => {
    db.demoBooking.findMany.mockResolvedValue([booking("requested"), booking("cancelled")]);

    const shaped = await listMyBookings(TUTOR.id);

    expect(shaped.map((b) => b.student.name)).toEqual(["Student", "Student"]);
    expect(JSON.stringify(shaped)).not.toContain("child@example.com");
  });

  it("keeps the student's own view of themself unchanged", async () => {
    db.demoBooking.findMany.mockResolvedValue([booking("requested")]);

    const [shaped] = await listMyBookings(NAMELESS.id);

    expect(shaped?.student.name).toBe("child@example.com");
  });
});
