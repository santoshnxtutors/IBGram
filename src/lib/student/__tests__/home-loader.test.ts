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
  missing: Set<string>;
};

const rows: Rows = { classes: [], notes: [], topics: [], reviews: [], invoices: 0, missing: new Set() };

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
  rows.missing = new Set();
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
