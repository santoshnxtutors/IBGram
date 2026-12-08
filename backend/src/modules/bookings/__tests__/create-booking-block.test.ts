// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `createBooking` and a tutor who blocked the student.
 *
 * `UserBlock` promises "A blocking B stops B reaching A". A demo booking puts
 * the student's own subject and notes on the tutor's desk and in the tutor's
 * inbox, so across a block:
 *
 *   1. **No booking and no email reach the tutor.** The `DemoRequest` is still
 *      written, for the admin desk, exactly as for a tutor with no login.
 *   2. **The student cannot tell.** The answer is the one a tutor with no login
 *      gives, because a block is silent.
 *   3. **The check runs the right way round.** The tutor is the blocker and the
 *      student the blocked; keyed the other way, it stops nothing.
 *   4. **A missing table is "nobody blocked"; a database that is down is not.**
 */

const db = {
  tutor: { findFirst: vi.fn() },
  studentProfile: { findUnique: vi.fn() },
  consentRecord: { findMany: vi.fn() },
  userBlock: { findUnique: vi.fn() },
  demoBooking: { create: vi.fn() },
  demoRequest: { create: vi.fn() },
  $transaction: vi.fn(),
};

const h = { sendMail: vi.fn() };

vi.mock("../../../lib/prisma", () => ({ prisma: db }));
vi.mock("../../../config/env", () => ({ getEnv: () => ({ NEXT_PUBLIC_SITE_URL: "https://www.ibgram.com/" }) }));
vi.mock("../../../lib/mail", () => ({ sendMail: h.sendMail, emailLayout: (_title: string, body: string) => body }));
vi.mock("../../../lib/google-calendar", () => ({ createDemoMeeting: vi.fn(), cancelDemoMeeting: vi.fn() }));

const { createBooking } = await import("../bookings.service");

const STUDENT = "student-1";
const TUTOR_USER = "tutor-user-1";

const INPUT = {
  tutorId: "tutor-row-1",
  subject: "IB Physics HL",
  scheduledAt: "2099-03-02T10:30:00.000Z",
  notes: "Words a tutor who blocked me must never read.",
};

const BOOKING = {
  id: "demo-1",
  subject: INPUT.subject,
  scheduledAt: new Date(INPUT.scheduledAt),
  status: "requested",
  notes: INPUT.notes,
  meetLink: null,
  studentId: STUDENT,
  tutorId: TUTOR_USER,
  createdAt: new Date("2099-03-01T10:30:00.000Z"),
  student: { id: STUDENT, firstName: "Aarav", lastName: "Shah", email: "aarav@example.com", avatarUrl: null },
  tutor: { id: TUTOR_USER, firstName: "Priya", lastName: "Menon", email: "priya@example.com", avatarUrl: null },
};

beforeEach(() => {
  vi.clearAllMocks();
  db.tutor.findFirst.mockResolvedValue({ userId: TUTOR_USER, displayName: "Priya Menon", slug: "priya-menon" });
  // An adult, so the under-18 gate passes without reading a consent row.
  db.studentProfile.findUnique.mockResolvedValue({ dateOfBirth: new Date("1990-01-01T00:00:00.000Z") });
  db.consentRecord.findMany.mockResolvedValue([]);
  db.userBlock.findUnique.mockResolvedValue(null);
  db.demoBooking.create.mockResolvedValue(BOOKING);
  db.demoRequest.create.mockResolvedValue({ id: "ask-1" });
  db.$transaction.mockImplementation(async (work: (tx: typeof db) => unknown) => work(db));
  h.sendMail.mockResolvedValue(true);
});

describe("createBooking: a tutor who blocked the student", () => {
  it("books and emails the tutor as before when there is no block", async () => {
    const result = await createBooking(STUDENT, INPUT);

    expect(result.booking).not.toBeNull();
    expect(db.demoBooking.create).toHaveBeenCalledTimes(1);
    expect(h.sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: "priya@example.com" }));
  });

  it("returns the DemoRequest id, so the site can put the ask on the demand desk", async () => {
    // The Next app's lead intake keys the Lead on (DemoRequest, id); without
    // the id the modal has nothing to hand it.
    await expect(createBooking(STUDENT, INPUT)).resolves.toMatchObject({ requestId: "ask-1" });
  });

  it("asks whether the TUTOR blocked the student, not the other way round", async () => {
    await createBooking(STUDENT, INPUT);

    expect(db.userBlock.findUnique).toHaveBeenCalledWith({
      where: { blockerId_blockedId: { blockerId: TUTOR_USER, blockedId: STUDENT } },
      select: { id: true },
    });
  });

  it("gives the tutor no booking and no email, and leaves the ask for the admin desk", async () => {
    db.userBlock.findUnique.mockResolvedValue({ id: "block-1" });

    await createBooking(STUDENT, INPUT);

    expect(db.demoBooking.create).not.toHaveBeenCalled();
    expect(h.sendMail).not.toHaveBeenCalled();
    expect(db.demoRequest.create.mock.calls[0]![0].data).toMatchObject({
      studentId: STUDENT,
      tutorId: "tutor-row-1",
      demoBookingId: null,
    });
  });

  it("answers the blocked student exactly as a tutor with no login would", async () => {
    db.userBlock.findUnique.mockResolvedValue({ id: "block-1" });
    const blocked = await createBooking(STUDENT, INPUT);

    db.tutor.findFirst.mockResolvedValue({ userId: null, displayName: "Priya Menon", slug: "priya-menon" });
    const noLogin = await createBooking(STUDENT, INPUT);

    expect(blocked).toEqual(noLogin);
    // A tutor with no login has no User id, so there is no block to ask about.
    expect(db.userBlock.findUnique).toHaveBeenCalledTimes(1);
  });

  it("reads a missing UserBlock table as nobody blocked, and still books", async () => {
    db.userBlock.findUnique.mockRejectedValue(Object.assign(new Error("table does not exist"), { code: "P2021" }));

    const result = await createBooking(STUDENT, INPUT);

    expect(result.booking).not.toBeNull();
    expect(db.demoBooking.create).toHaveBeenCalledTimes(1);
  });

  it("does not read a database that is down as 'not blocked'", async () => {
    db.userBlock.findUnique.mockRejectedValue(new Error("connection refused"));

    await expect(createBooking(STUDENT, INPUT)).rejects.toThrow("connection refused");
    expect(db.demoBooking.create).not.toHaveBeenCalled();
    expect(h.sendMail).not.toHaveBeenCalled();
  });
});
