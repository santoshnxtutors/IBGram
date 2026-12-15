import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "@prisma/client";

/**
 * "What we covered" is the record that stands in for a recording (§5.7.8), so
 * the failures worth pinning are the ones a family would act on:
 *
 *   - **The wrong boards.** The room saves the open page every thirty
 *     seconds; showing all 120 stills of an hour is noise, and showing only
 *     the last one loses every page but the final one.
 *   - **Somebody else's class.** The loader scopes by viewer, so another
 *     family's id must come back not-found rather than found.
 *   - **A note the tutor has not shared**, which the student must not read
 *     here any more than in their homework list.
 *   - **"No questions were pinned" about a class whose questions cannot be
 *     read**, which is a confident wrong answer, not an empty state.
 */

const db = {
  teachingSession: { findFirst: vi.fn() },
  studioRoom: { findUnique: vi.fn(), findMany: vi.fn() },
  studioEvent: { findMany: vi.fn() },
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

const { boardStills, loadClassRecord } = await import("../class-record");

const T = (minute: number) => new Date(Date.UTC(2026, 2, 4, 11, minute));
const still = (id: string, minute: number) => ({ id, at: T(minute) });

const SESSION = {
  id: "ts_1",
  subject: "Mathematics AA HL",
  scheduledAt: T(0),
  status: "completed",
  tutor: { displayName: "Priya Menon", availability: [] as { timezone: string }[] },
  student: { firstName: "Asha", lastName: "Rao", username: null },
  lessonNotes: [
    { topicsCovered: "Integration by parts", homework: "Exercise 4B", sharedWithParent: false, homeworkRows: [] as { dueAt: Date | null }[] },
  ],
  attendance: [{ status: "present", user: { firstName: "Asha", lastName: "Rao", username: null } }],
};

beforeEach(() => {
  db.teachingSession.findFirst.mockReset().mockResolvedValue(SESSION);
  db.studioRoom.findUnique.mockReset().mockResolvedValue(null);
  // doubtsForSession now finds rooms through doubtsForSessions' findMany.
  db.studioRoom.findMany.mockReset().mockResolvedValue([]);
  db.studioEvent.findMany.mockReset().mockResolvedValue([]);
});

describe("boardStills", () => {
  it("keeps each page as it was left, and the board as the lesson ended", () => {
    // Page 1 drawn over three stills, page 2 added at 11:10 and drawn over
    // two, page 3 added at 11:20 and drawn over one.
    const stills = [still("a", 2), still("b", 5), still("c", 9), still("d", 12), still("e", 18), still("f", 25)];

    expect(boardStills(stills, [T(10), T(20)]).map((row) => row.id)).toEqual(["c", "e", "f"]);
  });

  it("names one still once when two pages were added with nothing drawn between", () => {
    const stills = [still("a", 2), still("b", 30)];

    expect(boardStills(stills, [T(10), T(11)]).map((row) => row.id)).toEqual(["a", "b"]);
  });

  it("is the last still alone for a one-page lesson, and nothing for an undrawn one", () => {
    expect(boardStills([still("a", 2), still("b", 5)], []).map((row) => row.id)).toEqual(["b"]);
    expect(boardStills([], [T(10)])).toEqual([]);
  });
});

describe("loadClassRecord", () => {
  it("scopes the class to the viewer, so another family's id is not found", async () => {
    db.teachingSession.findFirst.mockResolvedValue(null);

    expect(await loadClassRecord("ts_other", "stu_1", "student")).toEqual({ state: "not-found" });
    expect(db.teachingSession.findFirst.mock.calls[0]?.[0]).toMatchObject({
      where: { id: "ts_other", studentId: "stu_1" },
    });

    await loadClassRecord("ts_other", "user_priya", "tutor");
    expect(db.teachingSession.findFirst.mock.calls[1]?.[0]).toMatchObject({
      where: { id: "ts_other", tutor: { userId: "user_priya" } },
    });
  });

  it("keeps an unshared note from the student, and not from the tutor who wrote it", async () => {
    const student = await loadClassRecord("ts_1", "stu_1", "student");
    const tutor = await loadClassRecord("ts_1", "user_priya", "tutor");
    if (student.state !== "ok" || tutor.state !== "ok") throw new Error("expected both records to load");

    expect(student.noteWithheld).toBe(true);
    expect(student.sections.find((section) => section.key === "topics")?.empty).toBe(true);
    expect(tutor.noteWithheld).toBe(false);
    expect(tutor.sections.find((section) => section.key === "topics")?.lines).toEqual(["Integration by parts"]);
  });

  it("calls the board and the doubts unknown when the Studio tables are missing", async () => {
    db.studioRoom.findUnique.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("The table `StudioRoom` does not exist", {
        code: "P2021",
        clientVersion: "6.19.3",
      }),
    );

    const record = await loadClassRecord("ts_1", "user_priya", "tutor");
    if (record.state !== "ok") throw new Error("the note and attendance should still load");

    expect(record.studioMigrated).toBe(false);
    // The rest of the record survives the missing half.
    expect(record.sections.map((section) => section.key)).toEqual(["topics", "homework", "attendance"]);
  });

  it("reads still ids without their payloads", async () => {
    // A still is the whole board. Loading 120 of them to list four would make
    // this the heaviest page in the dashboard; they are fetched one at a time,
    // when opened.
    db.studioRoom.findUnique.mockResolvedValue({ id: "room_1" });

    await loadClassRecord("ts_1", "user_priya", "tutor");

    const snapshotRead = db.studioEvent.findMany.mock.calls
      .map(([args]) => args as { where: { kind: unknown }; select: Record<string, unknown> })
      .find((args) => args.where.kind === "board.snapshot");
    expect(snapshotRead?.select).toEqual({ id: true, at: true });
  });

  it("shows the syllabus points the tutor tagged the board pages with, and nothing when none were", async () => {
    db.studioRoom.findUnique.mockResolvedValue({ id: "room_1" });
    db.studioEvent.findMany.mockImplementation(async (args: { where: { kind: unknown } }) => {
      const kinds = args.where.kind as { in?: string[] } | string;
      if (typeof kinds === "object" && kinds.in?.includes("page.tag")) {
        return [
          { at: T(10), kind: "page.add", payload: { pageId: "p-2", seq: 2 } },
          { at: T(11), kind: "page.tag", payload: { pageId: "p-2", subject: "Maths AA HL", reference: "5.6 Integration by parts" } },
        ];
      }
      return [];
    });

    const record = await loadClassRecord("ts_1", "stu_1", "student");
    if (record.state !== "ok") throw new Error("expected the record to load");
    expect(record.sections.find((section) => section.key === "board")?.lines).toEqual([
      "Page 1",
      "Page 2 — Maths AA HL · 5.6 Integration by parts",
    ]);

    db.studioEvent.findMany.mockReset().mockResolvedValue([]);
    const untagged = await loadClassRecord("ts_1", "stu_1", "student");
    if (untagged.state !== "ok") throw new Error("expected the record to load");
    expect(untagged.sections.some((section) => section.key === "board")).toBe(false);
  });

  it("says when shared homework is due, on the tutor's own date, and nothing of an unshared note", async () => {
    // 23:59 on the 11th in Kolkata is 18:29 UTC; in Los Angeles (summer time from 8 March) it is 06:59 UTC on the 12th.
    const shared = (dueAt: Date, timezone: string) => ({
      ...SESSION,
      tutor: { displayName: "Priya Menon", availability: [{ timezone }] },
      lessonNotes: [{ ...SESSION.lessonNotes[0], sharedWithParent: true, homeworkRows: [{ dueAt }] }],
    });
    const homework = async () => {
      const record = await loadClassRecord("ts_1", "stu_1", "student");
      if (record.state !== "ok") throw new Error("expected the record to load");
      return record.sections.find((section) => section.key === "homework")?.lines;
    };

    db.teachingSession.findFirst.mockResolvedValue(shared(new Date("2026-03-11T18:29:00Z"), "Asia/Kolkata"));
    expect(await homework()).toEqual(["Exercise 4B", "Due: 2026-03-11"]);
    db.teachingSession.findFirst.mockResolvedValue(shared(new Date("2026-03-12T06:59:00Z"), "America/Los_Angeles"));
    expect(await homework()).toEqual(["Exercise 4B", "Due: 2026-03-11"]);

    db.teachingSession.findFirst.mockResolvedValue({
      ...shared(new Date("2026-03-11T18:29:00Z"), "Asia/Kolkata"),
      lessonNotes: [{ ...SESSION.lessonNotes[0], homeworkRows: [{ dueAt: new Date("2026-03-11T18:29:00Z") }] }],
    });
    expect((await homework())?.join(" ")).not.toMatch(/Due/);
  });

  it("shows each page as it was last left, by its number, beside an older class's stills", async () => {
    // "old" is from before stills named their page. Page 1 was saved twice
    // (s1, then s2 in a new row after a pinned doubt), page 2 once, and page
    // 3's still was erased with the board, so its row is gone.
    db.studioRoom.findUnique.mockResolvedValue({ id: "room_1" });
    db.studioEvent.findMany.mockImplementation(async (args: { where: { kind: unknown } }) => {
      if (args.where.kind === "board.snapshot") return [still("old", 1), still("s1", 3), still("s2", 8), still("s3", 15)];
      const kinds = args.where.kind as { in?: string[] } | string;
      if (typeof kinds === "object" && kinds.in?.includes("page.still")) {
        return [
          { at: T(3), kind: "page.still", payload: { pageId: "page-1", stillId: "s1" } },
          { at: T(8), kind: "page.still", payload: { pageId: "page-1", stillId: "s2" } },
          { at: T(10), kind: "page.add", payload: { pageId: "p-2", seq: 2 } },
          { at: T(15), kind: "page.still", payload: { pageId: "p-2", stillId: "s3" } },
          { at: T(20), kind: "page.add", payload: { pageId: "p-3", seq: 3 } },
          { at: T(21), kind: "page.still", payload: { pageId: "p-3", stillId: "gone" } },
        ];
      }
      return [];
    });

    const record = await loadClassRecord("ts_1", "stu_1", "student");
    if (record.state !== "ok") throw new Error("expected the record to load");
    expect(record.boards).toEqual([
      { id: "old", at: T(1) },
      { id: "s2", at: T(8), page: 1 },
      { id: "s3", at: T(15), page: 2 },
    ]);
  });

  it("lists nothing twice when every still names its page", async () => {
    db.studioRoom.findUnique.mockResolvedValue({ id: "room_1" });
    db.studioEvent.findMany.mockImplementation(async (args: { where: { kind: unknown } }) => {
      if (args.where.kind === "board.snapshot") return [still("s1", 3)];
      const kinds = args.where.kind as { in?: string[] } | string;
      return typeof kinds === "object" && kinds.in?.includes("page.still")
        ? [{ at: T(3), kind: "page.still", payload: { pageId: "page-1", stillId: "s1" } }]
        : [];
    });

    const record = await loadClassRecord("ts_1", "stu_1", "student");
    if (record.state !== "ok") throw new Error("expected the record to load");
    expect(record.boards).toEqual([{ id: "s1", at: T(3), page: 1 }]);
  });
});
