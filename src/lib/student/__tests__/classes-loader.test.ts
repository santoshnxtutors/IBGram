import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "@prisma/client";

/**
 * `classes-loader.ts` decides three things a student acts on without seeing
 * the reason, so Prisma is replaced here and those three are pinned:
 *
 *   - **Whether Join is offered.** A tutor with no login cannot be seated in a
 *     Studio room, so a Join button for their class refuses the student on
 *     arrival and tells them the class is not on their timetable.
 *   - **Whether Rate is still asked.** The prompt used to be hard-coded
 *     unanswered for every demo, so a student who left the review was asked
 *     again under every class they had with that tutor.
 *   - **Whether a pinned doubt's board reaches the homework list**, and the
 *     difference between "none of your doubts became homework" and "we cannot
 *     tell", which a missing table used to collapse into one empty list.
 *
 * `doubts.ts` is the real one, so the loop is tested end to end through it
 * rather than against a stub that agrees with whatever this file assumes.
 */

const db = {
  teachingSession: { findMany: vi.fn() },
  attendance: { findMany: vi.fn() },
  eventLog: { findMany: vi.fn() },
  resourceLink: { findMany: vi.fn() },
  demoBooking: { findMany: vi.fn() },
  tutor: { findMany: vi.fn() },
  tutorReview: { findMany: vi.fn() },
  studioRoom: { findMany: vi.fn() },
  studioEvent: { findMany: vi.fn() },
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

const { loadStudentClasses } = await import("../classes-loader");

const STUDENT = "stu_1";
const AT = new Date("2026-03-04T11:00:00.000Z");

/** A `TeachingSession` row as the loader selects it. A test overrides only what it is about. */
function session(over: Record<string, unknown> = {}) {
  return {
    id: "ts_1",
    bookingId: null,
    packageId: null,
    tutorId: "tutor_1",
    subject: "Mathematics AA HL",
    scheduledAt: AT,
    durationMinutes: 60,
    mode: "online",
    status: "completed",
    meetLink: null,
    startedAt: null,
    cancellationFee: null,
    cancellationNote: null,
    tutor: { displayName: "Priya Menon", avatarUrl: null, slug: "priya-menon", userId: "user_priya" },
    package: null,
    lessonNotes: [],
    attendance: [],
    reviews: [],
    studioRoom: null,
    ...over,
  };
}

/** A `DemoBooking` row as the loader selects it. */
function demo(id: string, tutorProfile: { id: string; slug: string } | null) {
  return {
    id,
    subject: "Physics HL",
    scheduledAt: AT,
    status: "completed",
    notes: null,
    meetLink: null,
    tutor: { firstName: "Arjun", lastName: "Rao", avatarUrl: null, tutorProfile },
    teachingSessions: [],
  };
}

const sharedNote = (homework: string) => [
  { id: "note_1", topicsCovered: "Integration by parts", homework, sharedWithParent: true },
];

beforeEach(() => {
  for (const table of Object.values(db)) {
    for (const fn of Object.values(table)) fn.mockReset().mockResolvedValue([]);
  }
});

describe("Join", () => {
  it("offers the Studio only for a class whose tutor can be seated in it", async () => {
    db.teachingSession.findMany.mockResolvedValue([
      session({ id: "ts_login", status: "scheduled" }),
      session({
        id: "ts_admin_only",
        status: "scheduled",
        meetLink: "https://meet.example/abc",
        tutor: { displayName: "Office tutor", avatarUrl: null, slug: "office", userId: null },
      }),
    ]);

    const { classes } = await loadStudentClasses(STUDENT);
    const byId = new Map(classes.map((row) => [row.id, row]));

    expect(byId.get("ts_login")?.studioSessionId).toBe("ts_login");
    // No login, no room: the row falls back to the meeting link it already has
    // instead of a Join that ends on "this class is not on your timetable".
    expect(byId.get("ts_admin_only")?.studioSessionId).toBeNull();
    expect(byId.get("ts_admin_only")?.meetLink).toBe("https://meet.example/abc");
  });
});

describe("the currency a class's fee is shown in", () => {
  it("is the package's, else the tutor's, the one a package-less class is charged in", async () => {
    const tutor = { displayName: "Priya Menon", avatarUrl: null, slug: "priya-menon", userId: "user_priya", currency: "AED" };
    db.teachingSession.findMany.mockResolvedValue([
      session({
        id: "ts_package",
        status: "scheduled",
        packageId: "pkg_1",
        package: { ratePerSession: new Prisma.Decimal("1500.00"), currency: "INR" },
        tutor,
      }),
      // An admin cancel for the student's reason prices this at the tutor's
      // hourly rate, in the tutor's currency (`valueOfSession`).
      session({ id: "ts_hourly", status: "scheduled", cancellationFee: new Prisma.Decimal("75.00"), tutor }),
    ]);

    const byId = new Map((await loadStudentClasses(STUDENT)).classes.map((row) => [row.id, row]));

    expect(byId.get("ts_package")?.currency).toBe("INR");
    expect(byId.get("ts_hourly")?.currency).toBe("AED");
    expect(db.teachingSession.findMany.mock.calls[0]![0].select.tutor.select.currency).toBe(true);
  });
});

describe("Rate", () => {
  it("settles every prompt for a tutor this student has reviewed, demos included", async () => {
    db.tutorReview.findMany.mockResolvedValue([{ tutorId: "tutor_reviewed" }]);
    db.teachingSession.findMany.mockResolvedValue([
      session({ id: "ts_reviewed", tutorId: "tutor_reviewed" }),
      session({ id: "ts_other", tutorId: "tutor_other" }),
    ]);
    db.demoBooking.findMany.mockResolvedValue([
      // `DemoBooking.tutorId` is a User, so the match runs through the
      // tutor's profile — the id a review is filed under.
      demo("demo_reviewed", { id: "tutor_reviewed", slug: "reviewed" }),
      demo("demo_other", { id: "tutor_other", slug: "other" }),
      demo("demo_no_profile", null),
    ]);

    const { classes } = await loadStudentClasses(STUDENT);
    const reviewed = Object.fromEntries(classes.map((row) => [row.id, row.reviewed]));

    expect(reviewed).toEqual({
      ts_reviewed: true,
      ts_other: false,
      demo_reviewed: true,
      demo_other: false,
      demo_no_profile: false,
    });
  });

  it("reads this student's reviews once, by author", async () => {
    // Both halves need the set; a second read would be the same query twice
    // on every Classes page load.
    await loadStudentClasses(STUDENT);

    expect(db.tutorReview.findMany).toHaveBeenCalledTimes(1);
    expect(db.tutorReview.findMany.mock.calls[0]?.[0]).toMatchObject({ where: { authorUserId: STUDENT } });
  });
});

describe("a demo tutor's photo", () => {
  it("is the photo on their tutor profile, not the Google picture on their login", async () => {
    // A demo names the tutor's login, whose picture Google rewrites on every
    // sign-in. Messages already shows the profile photo; Classes must match.
    db.demoBooking.findMany.mockResolvedValue([
      { ...demo("demo_profile", { id: "tutor_1", slug: "arjun" }), tutorId: "user_arjun", tutor: { ...demo("x", null).tutor, avatarUrl: "https://lh3.googleusercontent.com/robot" } },
      { ...demo("demo_google_only", null), tutorId: "user_new", tutor: { ...demo("x", null).tutor, avatarUrl: "https://lh3.googleusercontent.com/new" } },
    ]);
    db.tutor.findMany.mockResolvedValue([{ userId: "user_arjun", avatarUrl: "/uploads/tutors/arjun.jpeg" }]);

    const { classes } = await loadStudentClasses(STUDENT);
    const photo = Object.fromEntries(classes.map((row) => [row.id, row.tutorPhotoUrl]));

    expect(photo).toEqual({
      demo_profile: "/api/media/tutors/arjun.jpeg",
      // No profile photo yet: the login's own picture is better than none.
      demo_google_only: "https://lh3.googleusercontent.com/new",
    });
  });
});

describe("pinned doubts", () => {
  it("bring the board the student pinned them on into the homework list", async () => {
    db.teachingSession.findMany.mockResolvedValue([
      session({
        lessonNotes: sharedNote("Exercise 4B.\nFrom the doubt you pinned in class:\n• why the sign flips"),
      }),
    ]);
    db.studioRoom.findMany.mockResolvedValue([{ id: "room_1", sessionId: "ts_1" }]);
    const studioRows = [
      { id: "snap_1", roomId: "room_1", kind: "board.snapshot", payload: { elements: [] }, at: AT },
      {
        id: "pin_1",
        roomId: "room_1",
        kind: "doubt.pin",
        payload: { text: "why the sign flips" },
        at: new Date(AT.getTime() + 60_000),
      },
    ];
    db.studioEvent.findMany.mockImplementation(async ({ where }: { where: { kind?: unknown } }) =>
      studioRows.filter((row) => typeof where.kind !== "string" || row.kind === where.kind),
    );

    const { homeworkDoubts } = await loadStudentClasses(STUDENT);

    expect(homeworkDoubts).toEqual([
      expect.objectContaining({
        sessionId: "ts_1",
        id: "pin_1",
        boardSnapshotId: "snap_1",
        line: "• why the sign flips",
      }),
    ]);
  });

  it("skips the Studio read for homework with no doubt line in it", async () => {
    // That read loads every board snapshot of the classes it is asked about,
    // and most homework is a sentence the tutor typed.
    db.teachingSession.findMany.mockResolvedValue([session({ lessonNotes: sharedNote("Paper 2, questions 4 to 7.") })]);

    const { homeworkDoubts } = await loadStudentClasses(STUDENT);

    expect(homeworkDoubts).toEqual([]);
    expect(db.studioRoom.findMany).not.toHaveBeenCalled();
    expect(db.studioEvent.findMany).not.toHaveBeenCalled();
  });

  it("says it cannot tell, rather than none, when the class tables are missing", async () => {
    db.teachingSession.findMany.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("The table `TeachingSession` does not exist", {
        code: "P2021",
        clientVersion: "6.19.3",
      }),
    );
    db.demoBooking.findMany.mockResolvedValue([demo("demo_1", null)]);

    const loaded = await loadStudentClasses(STUDENT);

    expect(loaded.migrated).toBe(false);
    expect(loaded.homeworkDoubts).toBeNull();
    // The demo is in a table that always exists, and it still shows.
    expect(loaded.classes.map((row) => row.id)).toEqual(["demo_1"]);
  });
});

describe("monthWindow (?month= paging)", () => {
  it("covers the UTC month plus a day either side", async () => {
    const { monthWindow } = await import("../classes-loader");
    expect(monthWindow("2026-03")).toEqual({
      gte: new Date("2026-02-28T00:00:00.000Z"),
      lt: new Date("2026-04-02T00:00:00.000Z"),
    });
    // December rolls into the next year.
    expect(monthWindow("2026-12")?.lt).toEqual(new Date("2027-01-02T00:00:00.000Z"));
  });

  it("is null for anything that is not a real month", async () => {
    const { monthWindow } = await import("../classes-loader");
    for (const bad of [null, undefined, "", "2026-13", "2026-3", "march", "2026-03-01"]) {
      expect(monthWindow(bad)).toBeNull();
    }
  });

  it("asks for the month plus everything upcoming, and nothing else changes without it", async () => {
    db.teachingSession.findMany.mockResolvedValue([]);
    db.demoBooking.findMany.mockResolvedValue([]);
    await loadStudentClasses(STUDENT, "2026-03");
    const where = db.teachingSession.findMany.mock.calls.at(-1)![0].where;
    expect(where.studentId).toBe(STUDENT);
    expect(where.OR[0].scheduledAt.gte).toEqual(new Date("2026-02-28T00:00:00.000Z"));
    expect(where.OR[1].scheduledAt.gte).toBeInstanceOf(Date);

    await loadStudentClasses(STUDENT, "nonsense");
    expect(db.teachingSession.findMany.mock.calls.at(-1)![0].where).toEqual({ studentId: STUDENT });
  });
});
