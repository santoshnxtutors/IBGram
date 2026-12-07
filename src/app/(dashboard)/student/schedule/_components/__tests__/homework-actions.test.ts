import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The student's half of tracked homework — studentplan S2.
 *
 * Both actions are public POST endpoints, so the cases worth pinning are the
 * leaks and the losses: whose homework a caller can read or hand in to, what
 * a hand-in may claim as its files, and that a corrected hand-in goes back to
 * the tutor instead of sitting under the mark the first version got.
 */

const db = vi.hoisted(() => ({
  user: null as { id: string; firstName: string | null; lastName: string | null; username: string } | null,
  homework: { findMany: vi.fn(), findFirst: vi.fn() },
  homeworkSubmission: { upsert: vi.fn() },
  notification: { create: vi.fn() },
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => db.user) }));
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { handInHomeworkAction, loadMyHomeworkAction } = await import("../homework-actions");

const mine = (name = "page1.jpg") => ({
  url: `/api/media/homework/in/hw_1/stu_1/lz3-ab12-${name}`,
  name,
  mime: "image/jpeg",
  size: 2_000_000,
});

const handIn = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [key, value] of Object.entries({ homeworkId: "hw_1", body: "", files: "[]", ...fields })) form.set(key, value);
  return form;
};

beforeEach(() => {
  vi.clearAllMocks();
  db.user = { id: "stu_1", firstName: "Asha", lastName: "Rao", username: "asha" };
  db.homework.findFirst.mockResolvedValue({
    id: "hw_1",
    session: { subject: "Physics HL" },
    tutor: { userId: "user_tutor" },
    submissions: [],
  });
  db.homeworkSubmission.upsert.mockResolvedValue({ id: "sub_1" });
  db.notification.create.mockResolvedValue({});
});

describe("loadMyHomeworkAction", () => {
  it("reads only the caller's homework, and only from notes the tutor has shared", async () => {
    // An unshared note's words are withheld from the class list, so its
    // deadline and files must not arrive by this door instead.
    db.homework.findMany.mockResolvedValue([]);

    await loadMyHomeworkAction();

    expect(db.homework.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: { studentId: "stu_1", lessonNote: { sharedWithParent: true } },
    });
  });

  it("tells a signed-out caller to sign in, without a query", async () => {
    db.user = null;

    expect(await loadMyHomeworkAction()).toEqual({ ok: false, error: "Sign in again to see your homework." });
    expect(db.homework.findMany).not.toHaveBeenCalled();
  });
});

describe("handInHomeworkAction", () => {
  it("finds the homework only as its student, on a shared note", async () => {
    await handInHomeworkAction(handIn({ body: "Q4: 12.5 m/s" }));

    expect(db.homework.findFirst.mock.calls[0]?.[0]).toMatchObject({
      where: { id: "hw_1", studentId: "stu_1", lessonNote: { sharedWithParent: true } },
    });
  });

  it("hands in words, files or both, and tells the tutor", async () => {
    const result = await handInHomeworkAction(handIn({ files: JSON.stringify([mine()]) }));

    expect(result).toEqual({ ok: true, message: "Handed in. Your tutor has been told." });
    expect(db.homeworkSubmission.upsert.mock.calls[0]?.[0]).toMatchObject({
      where: { homeworkId_studentId: { homeworkId: "hw_1", studentId: "stu_1" } },
      create: { homeworkId: "hw_1", studentId: "stu_1", body: null, attachments: [mine()] },
    });
    expect(db.notification.create.mock.calls[0]?.[0]).toMatchObject({
      data: { userId: "user_tutor", kind: "homework.submitted", href: "/tutor/homework" },
    });
  });

  it("refuses an empty hand-in before writing", async () => {
    // HomeworkSubmission_content_check would refuse it as a raw Postgres error.
    const result = await handInHomeworkAction(handIn({ body: "   " }));

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/nothing to hand in yet/) });
    expect(db.homeworkSubmission.upsert).not.toHaveBeenCalled();
  });

  it("refuses another student's upload as this student's work", async () => {
    const theirs = { ...mine(), url: "/api/media/homework/in/hw_1/stu_2/lz3-ab12-page1.jpg" };

    const result = await handInHomeworkAction(handIn({ files: JSON.stringify([theirs]) }));

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/not uploaded for this homework/) });
    expect(db.homeworkSubmission.upsert).not.toHaveBeenCalled();
  });

  it("sends a corrected version back to the tutor instead of leaving it under the old mark", async () => {
    db.homework.findFirst.mockResolvedValue({
      id: "hw_1",
      session: { subject: "Physics HL" },
      tutor: { userId: "user_tutor" },
      submissions: [{ id: "sub_1" }],
    });

    const result = await handInHomeworkAction(handIn({ body: "Fixed Q4." }));

    expect(result).toEqual({ ok: true, message: "Handed in again. Your tutor will mark the new version." });
    expect(db.homeworkSubmission.upsert.mock.calls[0]?.[0]).toMatchObject({
      update: { body: "Fixed Q4.", reviewedAt: null, reviewedById: null },
    });
  });

  it("does not report a failed hand-in when only the tutor's notification failed", async () => {
    db.notification.create.mockRejectedValue(new Error("notification insert failed"));

    expect(await handInHomeworkAction(handIn({ body: "Q4: 12.5 m/s" }))).toMatchObject({ ok: true });
  });

  it("finds nothing for homework that is not the caller's", async () => {
    db.homework.findFirst.mockResolvedValue(null);

    expect(await handInHomeworkAction(handIn({ body: "Q4" }))).toEqual({
      ok: false,
      error: "That homework is not on your account.",
    });
    expect(db.homeworkSubmission.upsert).not.toHaveBeenCalled();
  });
});
