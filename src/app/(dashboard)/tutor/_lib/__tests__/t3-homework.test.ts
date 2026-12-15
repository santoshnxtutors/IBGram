import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Tracked homework, at the tutor's two writes — teacherplan T3.
 *
 * Prisma is mocked, so nothing here proves atomicity; `attendance.test.ts`
 * says why that belongs to a real database. What a mock CAN prove is which
 * rows a write is allowed to touch, and that is what is pinned:
 *
 *   - the words go to the note and the deadline to the tracked row, as the
 *     end of the day in the TUTOR's zone — the day they picked;
 *   - homework a student has handed in is never deleted by clearing the box,
 *     because the delete would cascade their work away;
 *   - a file from another class's folder is refused before anything is
 *     written;
 *   - a review marks only work handed in to this tutor, and only the version
 *     the tutor actually read.
 */

const db = vi.hoisted(() => {
  const tx = {
    lessonNote: { upsert: vi.fn(), updateMany: vi.fn() },
    homework: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    homeworkSubmission: { updateMany: vi.fn() },
    familyMember: { findMany: vi.fn() },
    notification: { create: vi.fn(), createMany: vi.fn() },
    auditLog: { create: vi.fn() },
  };
  return {
    tx,
    prisma: {
      teachingSession: { findFirst: vi.fn() },
      homeworkSubmission: { findFirst: vi.fn() },
      $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
    },
  };
});

vi.mock("@/lib/db", () => ({ prisma: db.prisma, default: db.prisma }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/money/commission-rules", () => ({ loadRules: vi.fn() }));
vi.mock("@/lib/settings/store", () => ({ activeCancellationPolicy: vi.fn() }));
vi.mock("../t3-data", async (original) => ({
  ...(await original<typeof import("../t3-data")>()),
  tutorScope: vi.fn(async () => ({
    tutorId: "t-1",
    userId: "user-t",
    displayName: "Priya Menon",
    timezone: "Asia/Kolkata",
    currency: "INR",
    hourlyRate: null,
  })),
}));

const { reviewHomeworkAction, saveLessonNoteAction } = await import("../t3-actions");

const worksheet = { url: "/api/media/homework/set/s-1/lz3-ab12-worksheet.pdf", name: "worksheet.pdf", mime: "application/pdf", size: 9_000 };

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

const note = (over: Record<string, string> = {}) =>
  form({
    sessionId: "s-1",
    topicsCovered: "Projectile motion.",
    homework: "Paper 2, questions 4 to 7.",
    homeworkDue: "2026-12-03",
    homeworkFiles: JSON.stringify([worksheet]),
    studentRating: "",
    privateNote: "",
    sharedWithParent: "",
    ...over,
  });

beforeEach(() => {
  vi.clearAllMocks();
  db.prisma.teachingSession.findFirst.mockResolvedValue({
    id: "s-1",
    status: "completed",
    subject: "Physics HL",
    studentId: "u-1",
    scheduledAt: new Date("2026-11-28T10:30:00.000Z"),
    lessonNotes: [{ id: "n-1" }],
  });
  db.tx.lessonNote.upsert.mockResolvedValue({ id: "n-1" });
  db.tx.lessonNote.updateMany.mockResolvedValue({ count: 0 });
  db.tx.homework.findFirst.mockResolvedValue(null);
});

describe("saveLessonNoteAction — the tracked homework", () => {
  /** What the save's audit row says about the homework. */
  const audited = () =>
    (db.tx.auditLog.create.mock.calls[0]?.[0] as { data: { afterJson: { homework: unknown } } }).data.afterJson.homework;

  it("keeps the words on the note and the deadline on the tracked row, at the end of the tutor's day", async () => {
    const result = await saveLessonNoteAction(note());

    expect(result).toEqual({ ok: true, message: "Note updated. Not shared with the family." });
    // The words alone: no "Due:" line folded in for the student to read twice.
    expect(db.tx.lessonNote.upsert.mock.calls[0]?.[0]).toMatchObject({ update: { homework: "Paper 2, questions 4 to 7." } });
    expect(db.tx.homework.create).toHaveBeenCalledWith({
      data: {
        body: "Paper 2, questions 4 to 7.",
        // 23:59 on 3 December in Delhi is 18:29 UTC.
        dueAt: new Date("2026-12-03T18:29:00.000Z"),
        attachments: [worksheet],
        sessionId: "s-1",
        lessonNoteId: "n-1",
        tutorId: "t-1",
        studentId: "u-1",
      },
    });
    expect(audited()).toEqual({ due: "2026-12-03", files: 1 });
  });

  it("updates the tracked row it already has rather than adding a second", async () => {
    db.tx.homework.findFirst.mockResolvedValue({ id: "hw-1", _count: { submissions: 0 } });

    await saveLessonNoteAction(note({ homeworkDue: "" }));

    expect(db.tx.homework.findFirst.mock.calls[0]?.[0]).toMatchObject({ where: { lessonNoteId: "n-1", tutorId: "t-1" } });
    expect(db.tx.homework.create).not.toHaveBeenCalled();
    expect(db.tx.homework.update).toHaveBeenCalledWith({
      where: { id: "hw-1" },
      data: { body: "Paper 2, questions 4 to 7.", dueAt: null, attachments: [worksheet] },
    });
  });

  it("will not clear homework the student has handed in", async () => {
    // Clearing the box deletes the row, and the delete cascades to the
    // student's submission. Refused, and the whole save rolls back with it.
    db.tx.homework.findFirst.mockResolvedValue({ id: "hw-1", _count: { submissions: 1 } });

    const result = await saveLessonNoteAction(note({ homework: "", homeworkDue: "", homeworkFiles: "[]" }));

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/already handed this homework in/) });
    expect(db.tx.homework.delete).not.toHaveBeenCalled();
  });

  /** The classroom's note form: it has no file picker, so it sends no `homeworkFiles` at all. */
  const fromTheRoom = (over: Record<string, string> = {}) => {
    const sent = note(over);
    sent.delete("homeworkFiles");
    return sent;
  };

  it("leaves the files alone when the form that saves the note does not show them", async () => {
    // Attached at the note desk, then the note saved again from the classroom.
    db.tx.homework.findFirst.mockResolvedValue({ id: "hw-1", attachments: [worksheet], _count: { submissions: 0 } });

    expect(await saveLessonNoteAction(fromTheRoom())).toMatchObject({ ok: true });

    expect(db.tx.homework.update).toHaveBeenCalledWith({
      where: { id: "hw-1" },
      data: { body: "Paper 2, questions 4 to 7.", dueAt: new Date("2026-12-03T18:29:00.000Z") },
    });
    // The audit row says what this save set: a date, and no count of files it never touched.
    expect(audited()).toEqual({ due: "2026-12-03" });
  });

  it("will not clear homework whose files that form cannot show", async () => {
    // Clearing the box deletes the row, and the files the tutor cannot see from the classroom with it.
    db.tx.homework.findFirst.mockResolvedValue({ id: "hw-1", attachments: [worksheet], _count: { submissions: 0 } });

    const result = await saveLessonNoteAction(fromTheRoom({ homework: "", homeworkDue: "" }));

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/files attached/) });
    expect(db.tx.homework.delete).not.toHaveBeenCalled();
  });

  it("still clears homework with no files from that form", async () => {
    db.tx.homework.findFirst.mockResolvedValue({ id: "hw-1", attachments: [], _count: { submissions: 0 } });

    expect(await saveLessonNoteAction(fromTheRoom({ homework: "", homeworkDue: "" }))).toMatchObject({ ok: true });
    expect(db.tx.homework.delete).toHaveBeenCalledWith({ where: { id: "hw-1" } });
  });

  it("refuses a file uploaded for another class before writing anything", async () => {
    const elsewhere = { ...worksheet, url: "/api/media/homework/set/s-9/lz3-ab12-worksheet.pdf" };

    const result = await saveLessonNoteAction(note({ homeworkFiles: JSON.stringify([elsewhere]) }));

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/not uploaded for this homework/) });
    expect(db.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("refuses a due date before the class, which is a mistyped year rather than homework", async () => {
    const result = await saveLessonNoteAction(note({ homeworkDue: "2025-12-03" }));

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/before the class itself/) });
    expect(db.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("reviewHomeworkAction", () => {
  const version = "2026-11-29T09:00:00.000Z";
  const review = (over: Record<string, string> = {}) =>
    form({ submissionId: "sub-1", submittedAt: version, mark: "6/7", feedback: "Redo Q4.", ...over });

  beforeEach(() => {
    db.prisma.homeworkSubmission.findFirst.mockResolvedValue({
      id: "sub-1",
      studentId: "u-1",
      reviewedAt: null,
      mark: null,
      homework: { session: { subject: "Physics HL" } },
    });
    db.tx.homeworkSubmission.updateMany.mockResolvedValue({ count: 1 });
  });

  it("finds the work only through this tutor's homework, and marks the version that was read", async () => {
    const result = await reviewHomeworkAction(review());

    expect(result).toEqual({ ok: true, message: "Marked. Your student has been told." });
    expect(db.prisma.homeworkSubmission.findFirst.mock.calls[0]?.[0]).toMatchObject({
      where: { id: "sub-1", homework: { tutorId: "t-1" } },
    });
    expect(db.tx.homeworkSubmission.updateMany.mock.calls[0]?.[0]).toMatchObject({
      where: { id: "sub-1", submittedAt: new Date(version) },
      data: { mark: "6/7", feedback: "Redo Q4.", reviewedById: "user-t" },
    });
    expect(db.tx.notification.create.mock.calls[0]?.[0]).toMatchObject({ data: { userId: "u-1", kind: "homework.reviewed" } });
  });

  it("does not stamp a newer version the tutor has not seen", async () => {
    db.tx.homeworkSubmission.updateMany.mockResolvedValue({ count: 0 });

    const result = await reviewHomeworkAction(review());

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/handed in a new version/) });
    expect(db.tx.notification.create).not.toHaveBeenCalled();
  });

  it("asks for a mark or feedback before touching the database", async () => {
    // The CHECK would refuse it too, as a raw Postgres error.
    const result = await reviewHomeworkAction(review({ mark: " ", feedback: "" }));

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/Give a mark, write some feedback/) });
    expect(db.prisma.homeworkSubmission.findFirst).not.toHaveBeenCalled();
  });

  it("finds nothing for work handed in to somebody else", async () => {
    db.prisma.homeworkSubmission.findFirst.mockResolvedValue(null);

    expect(await reviewHomeworkAction(review())).toEqual({ ok: false, error: "That work was not handed in to you." });
    expect(db.prisma.$transaction).not.toHaveBeenCalled();
  });
});
