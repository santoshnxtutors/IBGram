import { beforeEach, describe, expect, it, vi } from "vitest";

import { mergeRefusal, splitByConflict } from "../merge";

const student = (id: string, extra: Partial<{ deletedAt: Date | null; isTutor: boolean; isStaff: boolean }> = {}) => ({
  id,
  deletedAt: null,
  isTutor: false,
  isStaff: false,
  ...extra,
});

describe("mergeRefusal", () => {
  it("allows two live student accounts", () => {
    expect(mergeRefusal(student("a"), student("b"))).toBeNull();
  });

  it("refuses the same account, a missing one, a deleted one, a tutor or a staff login", () => {
    expect(mergeRefusal(student("a"), student("a"))).toMatch(/same account/);
    expect(mergeRefusal(student("a"), null)).toMatch(/No student matches/);
    expect(mergeRefusal(null, student("b"))).toMatch(/no longer exists/);
    expect(mergeRefusal(student("a"), student("b", { deletedAt: new Date() }))).toMatch(/already deleted/);
    expect(mergeRefusal(student("a"), student("b", { isTutor: true }))).toMatch(/tutor/);
    expect(mergeRefusal(student("a", { isStaff: true }), student("b"))).toMatch(/staff/);
  });
});

describe("splitByConflict", () => {
  it("keeps rows the survivor already holds under the unique key out of the move", () => {
    const rows = [
      { id: "c1", tutorId: "t1" },
      { id: "c2", tutorId: "t2" },
    ];
    const { move, conflict } = splitByConflict(rows, (r) => r.tutorId, new Set(["t2"]));
    expect(move.map((r) => r.id)).toEqual(["c1"]);
    expect(conflict.map((r) => r.id)).toEqual(["c2"]);
  });
});

/* -------------------------------------------------------------------------- */
/* The action, against a recording transaction                                */
/* -------------------------------------------------------------------------- */

type Call = { model: string; method: string; args: Record<string, unknown> };

const merge = vi.hoisted(() => ({
  calls: [] as Call[],
  /** What each `findMany` answers, by "model.method". */
  reads: {} as Record<string, (args: Record<string, unknown>) => unknown[]>,
  ready: true,
}));

/** Any `tx.<model>.<method>(args)` is recorded; writes report one row touched. */
const tx = new Proxy(
  {},
  {
    get: (_root, model: string) =>
      new Proxy(
        {},
        {
          get: (_model, method: string) => async (args: Record<string, unknown>) => {
            merge.calls.push({ model, method, args });
            const read = merge.reads[`${model}.${method}`];
            if (read) return read(args);
            if (method === "findMany") return [];
            if (method === "updateMany") return { count: 1 };
            return { id: `${model}-row` };
          },
        },
      ),
  },
);

vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      findUnique: async () => ({ id: "survivor", deletedAt: null, tutorProfile: null, staffMember: null }),
      findFirst: async () => ({ id: "dupe", deletedAt: null, tutorProfile: null, staffMember: null }),
    },
  },
}));
vi.mock("@/lib/admin/schema-ready", () => ({
  tableReady: async () => merge.ready,
  columnReady: async () => merge.ready,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/app/admin/_lib/access", () => ({
  AccessDeniedError: class AccessDeniedError extends Error {},
  requireConfirmed: async () => ({ staffId: "staff-1", userId: "user-1", username: "asha", level: "owner", scopes: [] }),
}));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: async (_ctx: unknown, input: { run: (client: unknown) => Promise<unknown> }) => input.run(tx),
}));

const form = () => {
  const data = new FormData();
  data.set("survivorId", "survivor");
  data.set("duplicate", "dupe");
  data.set("reason", "Signed up twice with two email addresses.");
  return data;
};

const written = (model: string, method = "updateMany") => merge.calls.filter((call) => call.model === model && call.method === method);

describe("mergeStudentAction", () => {
  beforeEach(() => {
    merge.calls = [];
    merge.ready = true;
    merge.reads = {
      // The duplicate and the survivor both talk to tutor t1 (a clash); only
      // the duplicate talks to t2 (a clean move).
      "conversation.findMany": (args) =>
        (args.where as { studentId: string }).studentId === "dupe"
          ? [
              { id: "c-dupe-t1", tutorId: "t1" },
              { id: "c-dupe-t2", tutorId: "t2" },
            ]
          : [{ id: "c-surv-t1", tutorId: "t1" }],
      "thread.findMany": () => [
        { id: "th-dupe-t1", conversationId: "c-dupe-t1" },
        { id: "th-surv-t1", conversationId: "c-surv-t1" },
      ],
      "threadParticipant.findMany": (args) =>
        (args.where as { userId: string }).userId === "dupe"
          ? [
              { id: "p-emptied", threadId: "th-dupe-t1" },
              { id: "p-moving", threadId: "th-dupe-t2" },
            ]
          : [],
      "teachingHoliday.findMany": (args) =>
        (args.where as { studentId?: string }).studentId === "dupe"
          ? [
              { id: "h-1", scope: "student", tutorId: null, studentId: "dupe", name: "Exams", startDate: "2026-12-01", endDate: "2026-12-05", timezone: "Asia/Kolkata", startTime: null, endTime: null },
              { id: "h-2", scope: "student", tutorId: null, studentId: "dupe", name: "Trip", startDate: "2027-01-02", endDate: "2027-01-04", timezone: "Asia/Kolkata", startTime: null, endTime: null },
            ]
          : // The survivor already has the exam week off.
            [{ key: "student||survivor|2026-12-01|2026-12-05||" }],
    };
  });

  it("moves every table the duplicate owns, in the one audited transaction", async () => {
    const { mergeStudentAction } = await import("@/app/admin/students/[id]/actions");
    const result = await mergeStudentAction(form());
    expect(result.ok).toBe(true);

    for (const model of [
      "teachingSession",
      "tuitionPackage",
      "payment",
      "invoice",
      "demoBooking",
      "demoRequest",
      "homework",
      "studentRequest",
      "resourceLink",
      "iaEeDocument",
      "homeworkSubmission",
      "conversation",
      "message",
      "threadParticipant",
      "attendance",
      "familyMember",
      "consentRecord",
      "notification",
      "parentInvite",
      "session",
      "refreshToken",
    ]) {
      expect(written(model).length, `${model} was not moved`).toBeGreaterThan(0);
    }
    expect(written("consentRecord")[0]!.args).toEqual({ where: { userId: "dupe" }, data: { userId: "survivor" } });
    expect(written("notification")[0]!.args).toEqual({ where: { userId: "dupe" }, data: { userId: "survivor" } });
    expect(written("parentInvite").map((call) => call.args.data)).toEqual([
      { studentId: "survivor" },
      { invitedByUserId: "survivor" },
      { acceptedByUserId: "survivor" },
    ]);
    expect(written("user")[0]!.args).toMatchObject({ where: { id: "dupe", deletedAt: null } });
    expect(written("studentMerge", "create")).toHaveLength(1);
  });

  it("moves a clashing conversation's messages into the survivor's thread, not just its conversation", async () => {
    const { mergeStudentAction } = await import("@/app/admin/students/[id]/actions");
    await mergeStudentAction(form());

    const clash = written("message").find((call) => (call.args.where as { conversationId?: string }).conversationId === "c-dupe-t1");
    expect(clash!.args.data).toEqual({ conversationId: "c-surv-t1", threadId: "th-surv-t1" });
    // The emptied thread stays with the duplicate; the clean one moves.
    const moved = written("threadParticipant")[0]!.args.where as { id: { in: string[] } };
    expect(moved.id.in).toEqual(["p-moving"]);
  });

  it("re-keys the duplicate's absences for the survivor and leaves one the survivor already holds", async () => {
    const { mergeStudentAction } = await import("@/app/admin/students/[id]/actions");
    await mergeStudentAction(form());

    const updates = written("teachingHoliday", "update");
    expect(updates).toHaveLength(1);
    expect(updates[0]!.args).toMatchObject({
      where: { id: "h-2" },
      data: { studentId: "survivor", key: "student||survivor|2027-01-02|2027-01-04||" },
    });
  });

  it("leaves unmigrated tables alone instead of aborting the transaction", async () => {
    merge.ready = false;
    const { mergeStudentAction } = await import("@/app/admin/students/[id]/actions");
    const result = await mergeStudentAction(form());

    expect(result.ok).toBe(true);
    for (const model of ["consentRecord", "notification", "parentInvite", "teachingHoliday", "thread", "iaEeDocument", "studentMerge"]) {
      expect(merge.calls.some((call) => call.model === model), `${model} was touched`).toBe(false);
    }
    const clash = written("message").find((call) => (call.args.where as { conversationId?: string }).conversationId === "c-dupe-t1");
    expect(clash!.args.data).toEqual({ conversationId: "c-surv-t1" });
  });
});
