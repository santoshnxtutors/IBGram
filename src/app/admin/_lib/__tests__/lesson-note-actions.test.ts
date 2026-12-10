import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Writing up a class.
 *
 * The note is the record a billing dispute and a parent complaint are both
 * settled against, so the failures worth a test are the ones that corrupt it
 * quietly:
 *
 *   1. **`privateNote` must never reach a student or a parent.** It is the
 *      tutor's candid assessment of a child. One careless payload and it is in
 *      the parent's inbox, unrecallably. `the family's copy` below is the test
 *      that exists for this and nothing else — it reads EVERY string in EVERY
 *      notification row, not just the field somebody remembered to check.
 *   2. **Editing is an update, not a second note.** A session has one note per
 *      tutor; two rows means the surfaces disagree about what was taught.
 *   3. **`sharedWithParent` moves by compare-and-swap.** The `where` carries
 *      the old value, so two concurrent submits cannot both notify the family.
 *   4. **A class that never happened cannot be written up.** A note on a
 *      cancelled class is how "we taught it" ends up on the record of an hour
 *      nobody attended — on the record the family is invoiced against.
 *   5. **The tutor comes from the session, never the form.**
 *   6. **Nothing throws.** A thrown server action reaches the browser as an
 *      opaque digest, and a tutor who cannot tell whether their note saved
 *      writes it again.
 */

const db = vi.hoisted(() => ({
  teachingSession: { findUnique: vi.fn() },
  lessonNote: { upsert: vi.fn(), updateMany: vi.fn() },
  homework: { findFirst: vi.fn(), update: vi.fn(), create: vi.fn(), delete: vi.fn() },
  familyMember: { findMany: vi.fn() },
  notification: { createMany: vi.fn() },
}));

const h = vi.hoisted(() => ({
  mutateAs: vi.fn(),
  requireConfirmed: vi.fn(),
  /** Carries `reason`, which is what `describe()` branches on. */
  AccessDeniedError: class extends Error {
    constructor(
      readonly capability: string,
      readonly reason: string,
    ) {
      super(`Access denied: ${capability} (${reason})`);
    }
  },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("../audit", () => ({ mutateAs: h.mutateAs, AuditRequiredError: class extends Error {} }));
vi.mock("../access", () => ({
  requireConfirmed: h.requireConfirmed,
  AccessDeniedError: h.AccessDeniedError,
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));
// Only the predicate is needed, and a full `../sessions` would drag the whole
// read layer in. Matched by CODE, exactly as the real one is.
vi.mock("../sessions", () => ({
  isMissingColumnError: (e: unknown) => (e as { code?: string })?.code === "P2022",
}));

const { saveLessonNoteAction } = await import("../lesson-note-actions");

/** The candid half. No test may find this string in a family payload. */
const PRIVATE = "Coasting; the father pushes far too hard and she is miserable.";

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

/** A complete, valid submit. Individual tests override one field. */
function submit(overrides: Record<string, string> = {}) {
  return form({
    sessionId: "sess-1",
    topicsCovered: "Quadratics: completing the square",
    homework: "Exercise 4, questions 1-10",
    studentRating: "4",
    privateNote: PRIVATE,
    reason: "Tutor wrote up the class",
    ...overrides,
  });
}

const EXISTING = {
  id: "note-1",
  tutorId: "tutor-1",
  topicsCovered: "Linear equations",
  homework: null,
  studentRating: 3,
  privateNote: "Earlier private thought.",
  sharedWithParent: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.requireConfirmed.mockResolvedValue({
    staffId: "staff-1",
    userId: "ops-user",
    username: "ops",
    level: "lead",
    impersonating: null,
  });
  h.mutateAs.mockImplementation(
    async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) => input.run(db),
  );
  db.teachingSession.findUnique.mockResolvedValue({
    id: "sess-1",
    status: "scheduled",
    subject: "Maths HL",
    tutorId: "tutor-1",
    studentId: "student-1",
    tutor: { userId: "tutor-user" },
    lessonNotes: [],
  });
  db.lessonNote.upsert.mockResolvedValue({ id: "note-1" });
  db.lessonNote.updateMany.mockResolvedValue({ count: 1 });
  db.homework.findFirst.mockResolvedValue(null);
  db.familyMember.findMany.mockResolvedValue([{ userId: "parent-1", role: "parent" }]);
  db.notification.createMany.mockResolvedValue({ count: 1 });
});

/* -------------------------------------------------------------------------- */
/* The rule the whole file exists for                                         */
/* -------------------------------------------------------------------------- */

describe("the family's copy", () => {
  /** Every string the notification rows carry, flattened. */
  function notifiedStrings(): string[] {
    const out: string[] = [];
    for (const call of db.notification.createMany.mock.calls) {
      for (const row of (call[0] as { data: Array<Record<string, unknown>> }).data) {
        for (const value of Object.values(row)) {
          if (typeof value === "string") out.push(value);
        }
      }
    }
    return out;
  }

  it("carries the shared half and never the private note", async () => {
    const result = await saveLessonNoteAction(submit({ sharedWithParent: "on" }));
    expect(result).toMatchObject({ ok: true });

    const strings = notifiedStrings();
    expect(strings.length).toBeGreaterThan(0);

    // The shared half is there...
    expect(strings.some((s) => s.includes("Quadratics: completing the square"))).toBe(true);
    expect(strings.some((s) => s.includes("Exercise 4, questions 1-10"))).toBe(true);

    // ...and the private half is nowhere in the payload. Checked over every
    // field of every row, so a leak through `title`, `href` or a field added
    // later is caught as well as one through `body`.
    for (const value of strings) {
      expect(value).not.toContain(PRIVATE);
      expect(value.toLowerCase()).not.toContain("miserable");
    }
  });

  it("does not send the tutor's rating of the student either", async () => {
    // Not plainly the shared half — the schema calls it the tutor's read on how
    // the student did. Widening this payload is one line; narrowing it after a
    // parent has read it is impossible.
    await saveLessonNoteAction(
      submit({ sharedWithParent: "on", studentRating: "2", homework: "", topicsCovered: "Vectors" }),
    );
    const body = db.notification.createMany.mock.calls[0]![0].data[0].body as string;
    expect(body).toBe("Topics covered: Vectors");
  });

  it("tells the student directly when no parent is on file", async () => {
    db.familyMember.findMany.mockResolvedValue([]);
    await saveLessonNoteAction(submit({ sharedWithParent: "on" }));
    const rows = db.notification.createMany.mock.calls[0]![0].data as Array<{ userId: string }>;
    expect(rows.map((row) => row.userId)).toEqual(["student-1"]);
  });

  it("does not repeat a parent who appears in two family rows", async () => {
    db.familyMember.findMany.mockResolvedValue([
      { userId: "parent-1", role: "parent" },
      { userId: "parent-1", role: "Parent" },
    ]);
    await saveLessonNoteAction(submit({ sharedWithParent: "on" }));
    const rows = db.notification.createMany.mock.calls[0]![0].data as Array<{ userId: string }>;
    expect(rows).toHaveLength(1);
  });

  it("tells nobody when the note is not shared", async () => {
    const result = await saveLessonNoteAction(submit({ sharedWithParent: "" }));
    expect(result).toMatchObject({ ok: true });
    expect(db.notification.createMany).not.toHaveBeenCalled();
    expect((result as { message: string }).message).toMatch(/Not shared with the family/);
  });

  it("tells nobody when no student is attached", async () => {
    db.teachingSession.findUnique.mockResolvedValue({
      id: "sess-1",
      status: "scheduled",
      subject: "Maths HL",
      tutorId: "tutor-1",
      studentId: null,
      tutor: { userId: "tutor-user" },
      lessonNotes: [],
    });
    const result = await saveLessonNoteAction(submit({ sharedWithParent: "on" }));
    expect(result).toMatchObject({ ok: true });
    expect(db.notification.createMany).not.toHaveBeenCalled();
    expect((result as { message: string }).message).toMatch(/No student is attached/);
  });

  /**
   * `role` is free text and an import writes "Parent". Matched exactly in the
   * query, a household whose only parent was imported sent the note to the
   * child instead. The mock filters as Prisma does: `in` is an exact match.
   */
  describe("whatever the stored spelling of the parent's role", () => {
    type Where = {
      leftAt?: null;
      role?: { in: string[] };
      family?: { members: { some: { userId: string; leftAt: null } } };
    };
    const LEFT = new Date("2026-11-01T00:00:00Z");
    function household(parentRole: string) {
      return [
        { userId: "student-1", role: "student", leftAt: null },
        { userId: "par-1", role: parentRole, leftAt: null },
        { userId: "par-gone", role: "Parent", leftAt: LEFT },
        { userId: "sib-1", role: "Student", leftAt: null },
        { userId: "gp-1", role: "grandparent", leftAt: null },
      ];
    }
    function filtered(rows: ReturnType<typeof household>) {
      return async ({ where }: { where: Where }) => {
        for (const key of Object.keys(where)) {
          if (!["leftAt", "role", "family"].includes(key)) throw new Error(`unread filter ${key}`);
        }
        const inHousehold = rows.some((m) => m.userId === where.family?.members.some.userId && m.leftAt === null);
        return rows.filter(
          (m) => inHousehold && (where.leftAt !== null || m.leftAt === null) && (!where.role || where.role.in.includes(m.role)),
        );
      };
    }

    it.each(["parent", "Parent", " parent", "GUARDIAN"])("tells a parent stored as %j, and only them", async (role) => {
      db.familyMember.findMany.mockImplementation(filtered(household(role)));
      const result = await saveLessonNoteAction(submit({ sharedWithParent: "on" }));

      const rows = db.notification.createMany.mock.calls[0]![0].data as Array<{ userId: string }>;
      expect(rows.map((row) => row.userId)).toEqual(["par-1"]);
      expect((result as { message: string }).message).toMatch(/Shared with the family — 1 notified/);
    });

    it("tells the student when the household has no current parent", async () => {
      db.familyMember.findMany.mockImplementation(filtered(household("grandparent")));
      await saveLessonNoteAction(submit({ sharedWithParent: "on" }));

      const rows = db.notification.createMany.mock.calls[0]![0].data as Array<{ userId: string }>;
      expect(rows.map((row) => row.userId)).toEqual(["student-1"]);
    });
  });
});

describe("the audit row", () => {
  it("records that a private note exists, not what it says", async () => {
    await saveLessonNoteAction(submit({ sharedWithParent: "on" }));
    const input = h.mutateAs.mock.calls[0]![1];
    expect(JSON.stringify(input)).not.toContain(PRIVATE);
    expect(input.after).toMatchObject({ hasPrivateNote: true, sharedWithParent: true });
  });

  it("separates the tutor writing it from operations rewriting it", async () => {
    // Operations: the signed-in person is not the session's tutor.
    await saveLessonNoteAction(submit());
    expect(h.mutateAs.mock.calls[0]![1].action).toBe("lesson_note.ops_edited");
    expect(h.mutateAs.mock.calls[0]![1].metadata.authoredBy).toBe("ops");

    // The tutor's own write.
    vi.clearAllMocks();
    h.mutateAs.mockImplementation(
      async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) => input.run(db),
    );
    h.requireConfirmed.mockResolvedValue({ userId: "tutor-user", username: "t", impersonating: null });
    db.teachingSession.findUnique.mockResolvedValue({
      id: "sess-1",
      status: "scheduled",
      subject: "Maths HL",
      tutorId: "tutor-1",
      studentId: "student-1",
      tutor: { userId: "tutor-user" },
      lessonNotes: [],
    });
    db.lessonNote.upsert.mockResolvedValue({ id: "note-1" });
    db.lessonNote.updateMany.mockResolvedValue({ count: 1 });

    await saveLessonNoteAction(submit());
    expect(h.mutateAs.mock.calls[0]![1].action).toBe("lesson_note.written");
  });

  it("treats a write made while viewing as the tutor as an operations write", async () => {
    // While impersonating, ctx.userId IS the tutor's. Crediting the note to the
    // tutor would let an operator file an assessment of a child under a tutor's
    // name with nothing on the row to say otherwise.
    h.requireConfirmed.mockResolvedValue({
      userId: "tutor-user",
      username: "ops",
      impersonating: { userId: "tutor-user", label: "the tutor" },
    });
    await saveLessonNoteAction(submit());
    const input = h.mutateAs.mock.calls[0]![1];
    expect(input.action).toBe("lesson_note.ops_edited");
    expect(input.metadata.whileViewingAs).toBe("tutor-user");
  });

  it("carries the before-state when operations correct an existing note", async () => {
    db.teachingSession.findUnique.mockResolvedValue({
      id: "sess-1",
      status: "scheduled",
      subject: "Maths HL",
      tutorId: "tutor-1",
      studentId: "student-1",
      tutor: { userId: "tutor-user" },
      lessonNotes: [EXISTING],
    });
    await saveLessonNoteAction(submit());
    const input = h.mutateAs.mock.calls[0]![1];
    expect(input.entityId).toBe("note-1");
    expect(input.before).toMatchObject({ topicsCovered: "Linear equations", hasPrivateNote: true });
    expect(JSON.stringify(input.before)).not.toContain("Earlier private thought");
  });
});

/* -------------------------------------------------------------------------- */
/* One note per tutor per session                                             */
/* -------------------------------------------------------------------------- */

describe("the tracked homework row follows an ops edit", () => {
  // The student's homework list reads `Homework`, not the note's words; an
  // ops edit that changed only the note left the student the old homework.
  it("creates the row when ops adds homework to a note", async () => {
    await expect(saveLessonNoteAction(submit({ homework: "Ex 4B" }))).resolves.toMatchObject({ ok: true });
    expect(db.homework.create.mock.calls[0]![0].data).toMatchObject({
      body: "Ex 4B",
      lessonNoteId: "note-1",
      tutorId: "tutor-1",
      studentId: "student-1",
    });
  });

  it("rewrites the existing row's words and keeps the tutor's due date and files", async () => {
    db.homework.findFirst.mockResolvedValue({ id: "hw-1", _count: { submissions: 0 } });
    await saveLessonNoteAction(submit({ homework: "Ex 4C" }));
    expect(db.homework.update).toHaveBeenCalledWith({ where: { id: "hw-1" }, data: { body: "Ex 4C" } });
    expect(db.homework.create).not.toHaveBeenCalled();
  });

  it("removes the row when homework is cleared", async () => {
    db.homework.findFirst.mockResolvedValue({ id: "hw-1", _count: { submissions: 0 } });
    await saveLessonNoteAction(submit({ homework: "" }));
    expect(db.homework.delete).toHaveBeenCalledWith({ where: { id: "hw-1" } });
  });

  it("refuses to clear homework the student has handed in, in words", async () => {
    db.homework.findFirst.mockResolvedValue({ id: "hw-1", _count: { submissions: 1 } });
    const result = await saveLessonNoteAction(submit({ homework: "" }));
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/handed this homework in/);
    expect(db.homework.delete).not.toHaveBeenCalled();
  });
});

describe("saveLessonNoteAction", () => {
  it("writes through the unique pair, so two submits cannot make two notes", async () => {
    await expect(saveLessonNoteAction(submit())).resolves.toMatchObject({ ok: true });
    expect(db.lessonNote.upsert).toHaveBeenCalledTimes(1);
    expect(db.lessonNote.upsert.mock.calls[0]![0].where).toEqual({
      sessionId_tutorId: { sessionId: "sess-1", tutorId: "tutor-1" },
    });
  });

  it("edits in place rather than adding a second note", async () => {
    db.teachingSession.findUnique.mockResolvedValue({
      id: "sess-1",
      status: "scheduled",
      subject: "Maths HL",
      tutorId: "tutor-1",
      studentId: "student-1",
      tutor: { userId: "tutor-user" },
      lessonNotes: [EXISTING],
    });
    const result = await saveLessonNoteAction(submit({ topicsCovered: "Quadratics, take two" }));
    expect(result).toMatchObject({ ok: true });
    expect((result as { message: string }).message).toMatch(/Note updated/);

    const call = db.lessonNote.upsert.mock.calls[0]![0];
    expect(call.update.topicsCovered).toBe("Quadratics, take two");
    // The share flag is absent from `update` on purpose: it moves only through
    // the swap, so the upsert cannot race the notification.
    expect(call.update).not.toHaveProperty("sharedWithParent");
    expect(call.create.sharedWithParent).toBe(false);
  });

  it("takes the tutor from the session and ignores one supplied in the form", async () => {
    await saveLessonNoteAction(submit({ tutorId: "some-other-tutor" }));
    expect(db.lessonNote.upsert.mock.calls[0]![0].create.tutorId).toBe("tutor-1");
    expect(JSON.stringify(db.lessonNote.upsert.mock.calls[0]![0])).not.toContain("some-other-tutor");
  });

  it("stores a blank rating and blank homework as null, not as 0 or an empty string", async () => {
    await saveLessonNoteAction(submit({ studentRating: "", homework: "", privateNote: "" }));
    const create = db.lessonNote.upsert.mock.calls[0]![0].create;
    expect(create.studentRating).toBeNull();
    expect(create.homework).toBeNull();
    expect(create.privateNote).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* The share transition                                                       */
/* -------------------------------------------------------------------------- */

describe("sharing with the parent", () => {
  it("claims the transition in the where, so two submits cannot both notify", async () => {
    await saveLessonNoteAction(submit({ sharedWithParent: "on" }));
    expect(db.lessonNote.updateMany.mock.calls[0]![0]).toEqual({
      where: { sessionId: "sess-1", tutorId: "tutor-1", sharedWithParent: false },
      data: { sharedWithParent: true },
    });
  });

  it("does not notify twice when the note was already shared", async () => {
    db.lessonNote.updateMany.mockResolvedValue({ count: 0 });
    const result = await saveLessonNoteAction(submit({ sharedWithParent: "on" }));
    expect(result).toMatchObject({ ok: true });
    expect(db.notification.createMany).not.toHaveBeenCalled();
    expect((result as { message: string }).message).toMatch(/Already shared/);
  });

  it("un-shares through the mirror swap", async () => {
    db.teachingSession.findUnique.mockResolvedValue({
      id: "sess-1",
      status: "scheduled",
      subject: "Maths HL",
      tutorId: "tutor-1",
      studentId: "student-1",
      tutor: { userId: "tutor-user" },
      lessonNotes: [{ ...EXISTING, sharedWithParent: true }],
    });
    await saveLessonNoteAction(submit({ sharedWithParent: "" }));
    expect(db.lessonNote.updateMany.mock.calls[0]![0]).toEqual({
      where: { sessionId: "sess-1", tutorId: "tutor-1", sharedWithParent: true },
      data: { sharedWithParent: false },
    });
    expect(db.notification.createMany).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */
/* Refusals                                                                   */
/* -------------------------------------------------------------------------- */

describe("a class that never happened", () => {
  const cases: Array<[string, RegExp]> = [
    ["cancelled", /cancelled, so there is no lesson to write up/],
    ["no_show", /Nobody joined this class/],
    ["rescheduled", /class that replaced it/],
  ];

  for (const [status, sentence] of cases) {
    it(`refuses a note on a ${status} class, in a sentence`, async () => {
      db.teachingSession.findUnique.mockResolvedValue({
        id: "sess-1",
        status,
        subject: "Maths HL",
        tutorId: "tutor-1",
        studentId: "student-1",
        tutor: { userId: "tutor-user" },
        lessonNotes: [],
      });
      const result = await saveLessonNoteAction(submit());
      expect(result).toMatchObject({ ok: false });
      expect((result as { error: string }).error).toMatch(sentence);
      expect(db.lessonNote.upsert).not.toHaveBeenCalled();
      expect(h.mutateAs).not.toHaveBeenCalled();
    });
  }

  it("says so when the class has gone", async () => {
    db.teachingSession.findUnique.mockResolvedValue(null);
    const result = await saveLessonNoteAction(submit());
    expect(result).toMatchObject({ ok: false, error: "That class no longer exists." });
    expect(db.lessonNote.upsert).not.toHaveBeenCalled();
  });
});

describe("validation", () => {
  it("needs the topics covered, and says which field in words", async () => {
    const result = await saveLessonNoteAction(submit({ topicsCovered: "" }));
    expect(result).toMatchObject({ ok: false });
    // The bundled zod says "Invalid input" for any rule without its own
    // message, which tells a tutor nothing.
    expect((result as { error: string }).error).toMatch(/lesson covered/);
    expect((result as { error: string }).error).not.toMatch(/Invalid input/);
    expect(db.lessonNote.upsert).not.toHaveBeenCalled();
  });

  it("refuses a rating that is not 1 to 5", async () => {
    const result = await saveLessonNoteAction(submit({ studentRating: "9" }));
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/1 to 5/);
  });

  it("refuses a reason too short to explain anything", async () => {
    const result = await saveLessonNoteAction(submit({ reason: "fixed" }));
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/8 characters/);
    expect(h.requireConfirmed).not.toHaveBeenCalled();
  });

  it("turns the gate's refusal into a sentence rather than an opaque digest", async () => {
    h.requireConfirmed.mockRejectedValue(new h.AccessDeniedError("sessions.manage", "no-reason"));
    const result = await saveLessonNoteAction(submit());
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/at least 8 characters/);
  });

  it("returns an error rather than throwing when the database fails", async () => {
    db.teachingSession.findUnique.mockRejectedValue(new Error("connection terminated"));
    await expect(saveLessonNoteAction(submit())).resolves.toMatchObject({
      ok: false,
      error: "connection terminated",
    });
  });

  for (const code of ["P2021", "P2022"]) {
    it(`explains a missing migration (${code}) instead of a 500`, async () => {
      db.teachingSession.findUnique.mockRejectedValue(Object.assign(new Error("relation"), { code }));
      const result = await saveLessonNoteAction(submit());
      expect(result).toMatchObject({ ok: false });
      expect((result as { error: string }).error).toMatch(/migration has not been run/);
    });
  }
});
