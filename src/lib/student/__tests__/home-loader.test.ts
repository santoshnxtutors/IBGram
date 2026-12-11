import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `loadStudentHome` — the layer the student Home bugs actually lived in.
 *
 * The pure functions beside it (`needsYou`, `attainmentBands`) were tested and
 * correct. The failures were all here, in what the loader did or did not hand
 * them:
 *
 *   - the attainment band rendered for nobody, because nothing passed it notes
 *     and a syllabus;
 *   - "Rate your class" could never appear, because no class carried whether
 *     it had been reviewed;
 *   - a class booked into the Studio showed no Join button, because the card
 *     only ever looked at `meetLink`.
 *
 * So these run the real loader against a fake database and check what comes
 * OUT, including the distinction this codebase cares most about: a table that
 * does not exist is `null` ("we cannot tell you"), never `[]` or `0` ("there is
 * nothing") — a parent reads those two sentences differently.
 */

vi.mock("server-only", () => ({}));

// `isMissingSchema` matches on the error CODE, never the message.
const missing = () => Object.assign(new Error("relation does not exist"), { code: "42P01" });

type Rows = {
  classes: unknown[];
  notes: unknown[];
  topics: unknown[];
  reviews: unknown[];
  invoices: number;
  bookings: unknown[];
  tutors: unknown[];
  homework: unknown[];
  marks: unknown[];
  missing: Set<string>;
};

const rows: Rows = {
  classes: [],
  notes: [],
  topics: [],
  reviews: [],
  invoices: 0,
  bookings: [],
  tutors: [],
  homework: [],
  marks: [],
  missing: new Set(),
};

const read = <T,>(table: string, value: T) => async () => {
  if (rows.missing.has(table)) throw missing();
  return value;
};

vi.mock("@/lib/db", () => ({
  prisma: {
    notification: { findMany: vi.fn(() => read("Notification", [])()) },
    teachingSession: { findMany: vi.fn(() => read("TeachingSession", rows.classes)()) },
    attendance: { findMany: vi.fn(() => read("Attendance", [])()) },
    tuitionPackage: { findMany: vi.fn(() => read("TuitionPackage", [])()) },
    lessonNote: { findMany: vi.fn(() => read("LessonNote", rows.notes)()) },
    invoice: { count: vi.fn(() => read("Invoice", rows.invoices)()) },
    tutorReview: { findMany: vi.fn(() => read("TutorReview", rows.reviews)()) },
    syllabusTopic: { findMany: vi.fn(() => read("SyllabusTopic", rows.topics)()) },
    demoBooking: { findMany: vi.fn(() => read("DemoBooking", rows.bookings)()) },
    tutor: { findMany: vi.fn(() => read("Tutor", rows.tutors)()) },
    homework: { findMany: vi.fn(() => read("Homework", rows.homework)()) },
    eventLog: { findMany: vi.fn(() => read("EventLog", rows.marks)()) },
  },
}));

const { loadStudentHome } = await import("../home-loader");

const NOW = Date.parse("2026-11-30T09:00:00Z");

function session(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    bookingId: null,
    subject: "Physics HL",
    scheduledAt: new Date("2026-11-30T15:00:00Z"),
    durationMinutes: 60,
    mode: "online",
    status: "scheduled",
    meetLink: null,
    tutor: { displayName: "Tara", avatarUrl: null },
    reviews: [],
    studioRoom: null,
    tutorId: "tutor-1",
    ...extra,
  };
}

beforeEach(() => {
  rows.classes = [];
  rows.notes = [];
  rows.topics = [];
  rows.reviews = [];
  rows.invoices = 0;
  rows.bookings = [];
  rows.tutors = [];
  rows.homework = [];
  rows.marks = [];
  rows.missing = new Set();
});

/** A tracked homework row as the query returns it: shared note, nothing handed in. */
function homework(id: string, due: string | null, extra: Record<string, unknown> = {}) {
  return {
    id,
    sessionId: `s-${id}`,
    lessonNoteId: `n-${id}`,
    dueAt: due ? new Date(due) : null,
    createdAt: new Date("2026-11-20T10:00:00Z"),
    session: { subject: "Physics HL" },
    lessonNote: { homework: `Worksheet ${id}\nA doubt from class` },
    ...extra,
  };
}

describe("open homework on Home (W1)", () => {
  it("lists it due soonest, no deadline last, in the note's own words", async () => {
    rows.homework = [homework("late", "2026-12-05T10:00:00Z"), homework("none", null), homework("soon", "2026-12-01T10:00:00Z")];
    const home = await loadStudentHome("student-1", NOW);
    expect(home.homework!.map((row) => row.id)).toEqual(["soon", "late", "none"]);
    expect(home.homework![0]).toEqual({
      id: "soon",
      subject: "Physics HL",
      title: "Worksheet soon",
      dueAt: "2026-12-01T10:00:00.000Z",
    });
  });

  it("drops homework whose note was last marked done, and keeps it after an undo", async () => {
    rows.homework = [homework("a", "2026-12-01T10:00:00Z"), homework("b", "2026-12-02T10:00:00Z")];
    rows.marks = [
      // Newest first, as the query orders them: the latest word on each note stands.
      { type: "homework.undone", subjectId: "n-b", createdAt: new Date("2026-11-29T10:00:00Z") },
      { type: "homework.done", subjectId: "n-a", createdAt: new Date("2026-11-28T10:00:00Z") },
      { type: "homework.done", subjectId: "n-b", createdAt: new Date("2026-11-27T10:00:00Z") },
    ];
    const home = await loadStudentHome("student-1", NOW);
    expect(home.homework!.map((row) => row.id)).toEqual(["b"]);
  });

  it("shows one row per class and at most five", async () => {
    rows.homework = [
      homework("old", "2026-12-03T10:00:00Z", { sessionId: "same", createdAt: new Date("2026-11-01T10:00:00Z") }),
      homework("new", "2026-12-01T10:00:00Z", { sessionId: "same", createdAt: new Date("2026-11-02T10:00:00Z") }),
      ...["p", "q", "r", "s", "t"].map((id, index) => homework(id, `2026-12-1${index}T10:00:00Z`)),
    ];
    const home = await loadStudentHome("student-1", NOW);
    expect(home.homework).toHaveLength(5);
    expect(home.homework!.map((row) => row.id)).toContain("old");
    expect(home.homework!.map((row) => row.id)).not.toContain("new");
  });

  it("is null, not empty, when the Homework table is not migrated", async () => {
    rows.missing.add("Homework");
    const home = await loadStudentHome("student-1", NOW);
    expect(home.homework).toBeNull();
  });
});

describe("where Join goes", () => {
  it("uses the Meet link when the class has one", async () => {
    rows.classes = [session("s-1", { meetLink: "https://meet.google.com/abc" })];
    const home = await loadStudentHome("student-1", NOW);
    expect(home.classes![0]!.joinUrl).toBe("https://meet.google.com/abc");
  });

  it("goes to the Studio whenever the tutor has a login, room opened or not", async () => {
    // The regression: every Studio class had a null meetLink, so no Join button.
    rows.classes = [session("s-2", { tutor: { displayName: "Tara", avatarUrl: null, userId: "u-tara" } })];
    const home = await loadStudentHome("student-1", NOW);
    expect(home.classes![0]!.joinUrl).toBe("/studio/s-2/");
  });

  it("does not let a legacy Meet link override the Studio", async () => {
    rows.classes = [
      session("s-4", {
        meetLink: "https://meet.google.com/old",
        tutor: { displayName: "Tara", avatarUrl: null, userId: "u-tara" },
      }),
    ];
    const home = await loadStudentHome("student-1", NOW);
    expect(home.classes![0]!.joinUrl).toBe("/studio/s-4/");
  });

  it("offers nowhere to join when there is neither, rather than a dead button", async () => {
    rows.classes = [session("s-3")];
    const home = await loadStudentHome("student-1", NOW);
    expect(home.classes![0]!.joinUrl).toBeNull();
  });
});

describe("whether a class has been reviewed", () => {
  it("is true when a review is attached to the class itself", async () => {
    rows.classes = [session("s-1", { reviews: [{ id: "r-1" }] })];
    const home = await loadStudentHome("student-1", NOW);
    expect(home.classes![0]!.reviewed).toBe(true);
  });

  it("is true when this student has reviewed the tutor from the public page", async () => {
    // That review carries the author but no class, so matching on the class
    // alone would miss it and keep asking forever.
    rows.classes = [session("s-1", { tutorId: "tutor-9" })];
    rows.reviews = [{ tutorId: "tutor-9" }];
    const home = await loadStudentHome("student-1", NOW);
    expect(home.classes![0]!.reviewed).toBe(true);
  });

  it("is false otherwise, so the rate prompt can appear at all", async () => {
    rows.classes = [session("s-1")];
    rows.reviews = [{ tutorId: "someone-else" }];
    const home = await loadStudentHome("student-1", NOW);
    expect(home.classes![0]!.reviewed).toBe(false);
  });
});

describe("outstanding invoices", () => {
  it("passes the count through", async () => {
    rows.invoices = 2;
    expect((await loadStudentHome("student-1", NOW)).outstandingInvoices).toBe(2);
  });

  it("is null, not 0, when the Invoice table is missing", async () => {
    // 0 means "you owe nothing". A missing table means "we cannot tell you".
    rows.missing.add("Invoice");
    expect((await loadStudentHome("student-1", NOW)).outstandingInvoices).toBeNull();
  });
});

describe("the attainment band", () => {
  const note = (subject: string, rating: number) => ({
    topicsCovered: "Kinematics",
    studentRating: rating,
    session: { subject },
  });

  it("is drawn when a subject has three rated notes and a syllabus", async () => {
    rows.notes = [note("Physics HL", 5), note("Physics HL", 5), note("Physics HL", 4)];
    rows.topics = [
      { subjectName: "Physics HL", topic: "Kinematics" },
      { subjectName: "Physics HL", topic: "Forces and momentum" },
    ];
    const home = await loadStudentHome("student-1", NOW);
    expect(home.attainment).toHaveLength(1);
    expect(home.attainment![0]).toMatchObject({ subject: "Physics HL", notes: 3, topicsTotal: 2 });
  });

  it("is an empty list — not null — with too few notes, because that is a real answer", async () => {
    rows.notes = [note("Physics HL", 5), note("Physics HL", 4)];
    rows.topics = [{ subjectName: "Physics HL", topic: "Kinematics" }];
    expect((await loadStudentHome("student-1", NOW)).attainment).toEqual([]);
  });

  it("does not read the syllabus at all when there are no notes", async () => {
    // Loading the whole syllabus to discover a student has no graded notes is
    // a few thousand rows of nothing on the busiest page.
    const { prisma } = await import("@/lib/db");
    vi.mocked(prisma.syllabusTopic.findMany).mockClear();
    await loadStudentHome("student-1", NOW);
    expect(prisma.syllabusTopic.findMany).not.toHaveBeenCalled();
  });

  it("is null when the lesson-note table is missing", async () => {
    rows.missing.add("LessonNote");
    expect((await loadStudentHome("student-1", NOW)).attainment).toBeNull();
  });
});

describe("a booked tutor's photo", () => {
  it("is the photo on their tutor profile, not the Google picture on their login", async () => {
    // Demo bookings name the tutor's login; its picture is whatever Google
    // last sent. The profile photo is the one they chose for students.
    rows.bookings = [{ tutorId: "user-ajay" }];
    rows.tutors = [{ userId: "user-ajay", avatarUrl: "/uploads/tutors/ajay.jpeg" }];
    expect((await loadStudentHome("student-1", NOW)).tutorPhotos).toEqual({
      "user-ajay": "/api/media/tutors/ajay.jpeg",
    });
  });

  it("is absent when the tutor has no profile photo, so the booking's own picture is used", async () => {
    rows.bookings = [{ tutorId: "user-new" }];
    expect((await loadStudentHome("student-1", NOW)).tutorPhotos).toEqual({});
  });

  it("does not take Home down when demo bookings are not migrated", async () => {
    rows.missing.add("DemoBooking");
    expect((await loadStudentHome("student-1", NOW)).tutorPhotos).toEqual({});
  });
});
