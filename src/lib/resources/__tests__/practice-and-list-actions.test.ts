import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Practice papers and My list through the real actions, against a stand-in database: what is chosen,
 * what a hand-in shows, who may keep what, when it comes back, and one notice a day.
 */

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const store = vi.hoisted(() => ({ questions: [] as Row[], marks: [] as Row[], sittings: [] as Row[], attempts: [] as Row[], saved: [] as Row[], remarks: [] as Row[], writing: [] as Row[], progress: null as unknown, notices: [] as Row[] }));
const db = vi.hoisted(() => {
  const TYPE = (id: string, pattern: string[]) => ({ id, title: id, kind: "type", pattern, clue: "C", for: "Criterion D", marks: 1, spot: "S", plan: ["1", "2"], stem: "Q", steps: [{ do: "D", why: "W", marks: 1 }], trap: "T", twists: [{ change: "A", then: "B" }, { change: "A", then: "B" }], yours: { q: "Q", a: "A" } });
  const sameItem = (r: Row, w: Row) => r.userId === w.userId && r.productId === w.productId && r.kind === w.kind && r.ref === w.ref;
  const client: Row = {
    resQuestion: {
      findMany: async ({ where }: Row) => store.questions.filter((q) => (!where.id || where.id.in.includes(q.id)) && (!where.mode || (where.mode.in ?? [where.mode]).includes(q.mode)) && (!where.mock || q.mock === where.mock) && (!where.pattern || where.pattern.in.includes(q.pattern)) && (where.extended === undefined || q.extended === where.extended)),
      groupBy: async ({ where }: Row) => {
        const rows = store.questions.filter((q) => where.mode.in.includes(q.mode) && (where.extended === undefined || q.extended === where.extended));
        return [...new Set(rows.map((q) => q.pattern))].map((pattern) => ({ pattern, _count: rows.filter((q) => q.pattern === pattern).length }));
      },
    },
    resMark: {
      findMany: async ({ where }: Row) => store.marks.filter((m) => !where.questionId || where.questionId.in.includes(m.questionId)),
      findUnique: async () => null,
    },
    resSitting: {
      findFirst: async ({ where }: Row) => store.sittings.find((s) => (where.id ? s.id === where.id : s.mock === where.mock && !s.submittedAt) && s.userId === where.userId) ?? null,
      create: async ({ data }: Row) => {
        const row = { id: `s${store.sittings.length + 1}`, submittedAt: null, attemptId: null, questionIds: null, startedAt: new Date(), ...data };
        store.sittings.push(row);
        return row;
      },
      update: async ({ where, data }: Row) => Object.assign(store.sittings.find((s) => s.id === where.id)!, data),
      updateMany: async ({ where, data }: Row) => {
        const rows = store.sittings.filter((s) => s.id === where.id && !s.submittedAt);
        rows.forEach((r) => Object.assign(r, data));
        return { count: rows.length };
      },
    },
    resAttempt: {
      create: async ({ data }: Row) => {
        const row = { id: `a${store.attempts.length + 1}`, ...data };
        store.attempts.push(row);
        return row;
      },
      findFirst: async ({ where }: Row) => store.attempts.find((a) => a.id === where.id) ?? null,
      findMany: async () => [],
    },
    resSaved: {
      findUnique: async ({ where }: Row) => store.saved.find((r) => sameItem(r, where.userId_productId_kind_ref)) ?? null,
      count: async () => store.saved.length,
      upsert: async ({ where, create, update }: Row) => {
        const row = store.saved.find((r) => sameItem(r, where.userId_productId_kind_ref));
        if (row) return Object.assign(row, update);
        store.saved.push({ id: `k${store.saved.length + 1}`, ...create });
      },
      deleteMany: async ({ where }: Row) => void (store.saved = store.saved.filter((r) => !sameItem(r, where))),
      findMany: async ({ where }: Row) => store.saved.filter((r) => r.remindAt && r.remindAt <= where.remindAt.lte && !r.remindedAt && !r.doneAt),
      updateMany: async ({ where, data }: Row) => {
        const rows = store.saved.filter((r) => where.id.in.includes(r.id) && !r.remindedAt);
        rows.forEach((r) => Object.assign(r, data));
        return { count: rows.length };
      },
    },
    resRemark: {
      upsert: async ({ where, create, update }: Row) => {
        const row = store.remarks.find((r) => r.userId === where.userId_questionId.userId && r.questionId === where.userId_questionId.questionId);
        if (row) return Object.assign(row, update);
        store.remarks.push({ ...create });
      },
      deleteMany: async ({ where }: Row) => void (store.remarks = store.remarks.filter((r) => r.userId !== where.userId || r.questionId !== where.questionId)),
    },
    resRoom: {
      findFirst: async ({ where }: Row) =>
        where.topic === "algebra/one"
          ? { content: { title: "One", minutes: 5, big: "B", sections: [{ id: "idea", title: "Idea", kind: "idea", text: "T" }, { id: "recall", title: "Say it", kind: "recall", items: [{ q: "Why?", a: "So." }] }, { id: "hard", title: "Hard", kind: "idea", text: "T", extended: true }, { id: "types", title: "Types", kind: "types", text: "T" }, TYPE("best", ["m-optimise"]), { ...TYPE("prove", ["m-proof"]), extended: true }] } }
          : null,
    },
    resWriting: {
      upsert: async ({ where, create, update }: Row) => {
        const at = where.userId_productId_topic_section_place;
        const row = store.writing.find((r) => Object.entries(at).every(([k, v]) => r[k] === v));
        if (row) return Object.assign(row, update);
        store.writing.push({ ...create });
      },
      deleteMany: async ({ where }: Row) => void (store.writing = store.writing.filter((r) => !Object.entries(where).every(([k, v]) => r[k] === v))),
    },
    resProgress: {
      upsert: async ({ create }: Row) => void (store.progress ??= create.state),
      update: async ({ data }: Row) => void (store.progress = JSON.parse(JSON.stringify(data.state))),
      findUnique: async () => (store.progress ? { state: store.progress } : null),
    },
    resOrg: { findUnique: async () => null },
    $executeRaw: async () => 1,
    $queryRaw: async (sql: TemplateStringsArray) =>
      sql.join("").includes("jsonb_array_elements") ? store.questions.filter((q) => q.mode === "bank").map((q) => ({ id: q.id, criterion: q.parts[0].criterion, marks: q.parts[0].marks })) : [{ state: store.progress }],
  };
  client.$transaction = async (fn: (tx: unknown) => unknown) => fn(client);
  return client;
});
vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => ({ id: "u1", accountType: "student" })), isViewingAs: vi.fn(async () => false) }));
vi.mock("@/lib/rate-limit-shared", () => ({ sharedLimit: () => async () => false }));
vi.mock("@/lib/notify/user", () => ({
  notifyUsers: vi.fn(async (draft: Row, ids: string[]) => {
    const seen = store.notices.some((n) => n.subjectId === draft.subjectId && n.to === ids[0]);
    if (!seen) store.notices.push({ ...draft, to: ids[0] });
    return { created: seen ? 0 : 1, duplicates: 0, error: null };
  }),
}));
const course = vi.hoisted(() => ({ years: [4, 5] as number[], extended: true, programme: "MYP" }));
vi.mock("@/lib/resources/suite", () => ({
  openSuite: vi.fn(async (_u: string, slug: string) => ({
    product: { id: "pool", slug, kind: "suite", title: "MYP Maths", status: "published", details: {}, programme: course.programme, code: "AA" },
    pool: { id: "pool", slug: "pool", title: "MYP Maths", subject: "Mathematics", programme: course.programme, code: "AA", details: {} },
    suite: { branches: [{ slug: "algebra", title: "Algebra", topics: [{ slug: "one", title: "One", year: null, subtopics: [] }] }], skills: [], mocks: [{ key: "mock-1", title: "Mock 1", minutes: 120, summary: "", year: null, tier: null, elite: false }] },
    years: course.years,
    extended: course.extended,
    until: null,
    family: [],
  })),
}));
const trial = vi.hoisted(() => ({ scope: null as unknown }));
vi.mock("@/lib/resources/trial-gate", async (original) => ({ ...(await original<object>()), trialOf: vi.fn(async () => trial.scope), onlyOpened: vi.fn(async () => []) }));

const act = await import("@/app/(dashboard)/student/resources/suite-actions");
const { clearOutlineCache } = await import("../questions");
const { sweepReviewReminders } = await import("../review-reminders");

const question = (id: string, extra: Row = {}): Row => ({
  id, code: id, mode: "bank", section: null, rung: null, angle: null, skill: null, criteria: ["D"], difficulty: 2, calculator: false, stem: "S", steps: null, position: 0,
  topic: "algebra/one", skillPath: null, mock: null, year: null, pattern: null, paper: null, intents: [], extended: false,
  parts: [{ label: "a", text: "Find x.", marks: 5, kind: "num", criterion: "D", answer: [6], scheme: ["M1 SECRET-SCHEME", "A4 6"], solution: "SECRET-SOLUTION" }],
  ...extra,
});
const DAY = 86_400_000;
const inDays = (iso: string | null) => (iso ? Math.round((new Date(iso).getTime() - Date.now()) / DAY) : null);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const good = (res: any) => {
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return res;
};

beforeEach(() => {
  Object.assign(store, { questions: Array.from({ length: 12 }, (_, i) => question(`q${i}`)), marks: [], sittings: [], attempts: [], saved: [], remarks: [], writing: [], progress: null, notices: [] });
  Object.assign(course, { years: [4, 5], extended: true, programme: "MYP" });
  trial.scope = null;
  clearOutlineCache();
});

describe("a practice paper", () => {
  it("is chosen at Begin, new questions first, kept on the sitting and resumed as it was", async () => {
    store.marks = Array.from({ length: 5 }, (_, i) => ({ questionId: `q${i}`, best: 5, max: 5 }));
    const first = good(await act.startMockAction("myp", "practice-30-d"));
    const ids = first.questions.map((q: Row) => q.id);
    expect(ids).toHaveLength(5);
    expect(ids.every((id: string) => Number(id.slice(1)) >= 5)).toBe(true);
    expect(JSON.stringify(first)).not.toContain("SECRET");
    expect(store.sittings[0].questionIds).toEqual(ids);
    const again = good(await act.startMockAction("myp", "practice-30-d"));
    expect(again.sitting.id).toBe(first.sitting.id);
    expect(again.questions.map((q: Row) => q.id)).toEqual(ids);
  });

  it("saves and marks its own questions; a blank part shows no solution", async () => {
    const { sitting, questions } = good(await act.startMockAction("myp", "practice-30-d"));
    const right = questions[0].id;
    good(await act.saveMockAction("myp", sitting.id, { [right]: { a: "6" } }, []));
    const done = good(await act.submitMockAction("myp", sitting.id, { [right]: { a: "6" } }));
    expect(done).toMatchObject({ score: 5, max: 25 });
    expect(done.byCriterion).toEqual({ D: { got: 5, max: 25 } });
    const blank = done.results.filter((r: Row) => r.id !== right);
    expect(blank).toHaveLength(4);
    expect(JSON.stringify(blank)).not.toContain("SECRET");
    expect(store.attempts[0].detail.mock).toBe("practice-30-d");
  });

  it("is refused when the key is not in the course, when there are too few questions, and in a trial", async () => {
    for (const key of ["practice-30-p1", "practice-30-in-geometry-d"]) expect(await act.startMockAction("myp", key)).toMatchObject({ ok: false, error: "That mock is not in your course." });
    expect(await act.startMockAction("myp", "practice-30-a")).toMatchObject({ ok: false, error: expect.stringContaining("not enough questions") });
    trial.scope = { productId: "pool", limits: { setsPerHour: 30 }, message: "Trial.", href: "/", paid: null };
    expect(await act.startMockAction("myp", "practice-30-d")).toMatchObject({ ok: false, error: expect.stringContaining("full course") });
    expect(store.sittings).toHaveLength(0);
  });

  it("gives Paper 3 to HL only", async () => {
    Object.assign(course, { programme: "IB DP", years: [1, 2], extended: false });
    store.questions = Array.from({ length: 4 }, (_, i) => question(`p${i}`, { paper: "P3", parts: [{ ...question("x").parts[0], marks: 27 }] }));
    expect(await act.startMockAction("dp", "practice-60-p3")).toMatchObject({ ok: false });
    course.extended = true;
    expect(good(await act.startMockAction("dp", "practice-60-p3")).questions).toHaveLength(2);
  });
});

describe("My list", () => {
  it("keeps a question with a reminder, changes it, and lets it go", async () => {
    expect(inDays(good(await act.saveItemAction("myp", "question", "q1", "3-days")).saved.remindAt)).toBe(3);
    good(await act.saveItemAction("myp", "question", "q1", "none"));
    expect(store.saved).toHaveLength(1);
    expect(store.saved[0]).toMatchObject({ userId: "u1", slug: "myp", remindAt: null });
    good(await act.removeItemAction("myp", "question", "q1"));
    expect(store.saved).toHaveLength(0);
  });

  it("refuses what is not in the course, and a mock question before its paper is handed in", async () => {
    store.questions.push(question("mq", { mode: "paper", mock: "mock-1" }));
    for (const [kind, ref] of [["question", "nope"], ["topic", "algebra/two"], ["question", "mq"], ["puzzle", "q1"]] as const) {
      expect((await act.saveItemAction("myp", kind as "question", ref, "none")).ok).toBe(false);
    }
    expect((await act.listQuestionsAction("myp", ["mq"])).ok).toBe(false);
    expect((await act.checkSuiteQuestionAction("myp", "mq", { a: "1" })).ok).toBe(false);
    store.marks = [{ questionId: "mq", best: 0, max: 5 }];
    expect(good(await act.listQuestionsAction("myp", ["mq", "q1"])).questions.map((q: Row) => q.id)).toEqual(["mq", "q1"]);
    expect(good(await act.checkSuiteQuestionAction("myp", "mq", { a: "6" })).result.got).toBe(5);
  });

  it("sends a trial only questions it has opened", async () => {
    trial.scope = { productId: "pool", limits: { setsPerHour: 30 }, message: "Trial.", href: "/", paid: null };
    expect((await act.listQuestionsAction("myp", ["q1"])).ok).toBe(false);
    expect((await act.saveItemAction("myp", "question", "q1", "none")).ok).toBe(false);
  });

  it("spaces a mistake out until it is fixed", async () => {
    const gaps = [];
    for (let i = 0; i < 3; i += 1) gaps.push(inDays(good(await act.reviewItemAction("myp", "mistake", "q1", true)).saved.remindAt));
    expect(gaps).toEqual([3, 7, 21]);
    expect(good(await act.reviewItemAction("myp", "mistake", "q1", true)).done).toBe(true);
    expect(store.saved[0].doneAt).toBeInstanceOf(Date);
  });
});

describe("the reminder job", () => {
  const due = (id: string, extra: Row = {}) => ({ id, userId: "u1", productId: "pool", kind: "question", ref: id, slug: "myp", remindAt: new Date(Date.now() - 1000), remindedAt: null, doneAt: null, ...extra });

  it("sends one notice for everything due, once", async () => {
    store.saved = [due("k1"), due("k2"), due("k3", { remindAt: new Date(Date.now() + DAY) })];
    expect(await sweepReviewReminders()).toEqual({ due: 2, notices: 1 });
    expect(store.notices[0]).toMatchObject({ to: "u1", title: "2 things you saved are ready to review", href: "/student/resources/myp/?tab=list" });
    expect(await sweepReviewReminders()).toEqual({ due: 0, notices: 0 });
  });

  it("sends nothing about a course that has ended", async () => {
    course.years = [];
    store.saved = [due("k1")];
    expect(await sweepReviewReminders()).toEqual({ due: 1, notices: 0 });
    expect(store.notices).toHaveLength(0);
  });
});

describe("writing in a concept room", () => {
  const at = ["myp", "algebra/one", "recall", "0"] as const;

  it("keeps one row for a place with what it asked, changes it, and takes it away when it is emptied", async () => {
    good(await act.saveWritingAction(...at, { text: "Because\nit is", said: null }));
    good(await act.saveWritingAction(...at, { text: "Because", said: "not" }));
    expect(store.writing).toEqual([{ userId: "u1", productId: "pool", topic: "algebra/one", section: "recall", place: "0", part: "Say it", ask: "Why?", text: "Because", said: "not" }]);
    good(await act.saveWritingAction(...at, { text: "  ", said: null }));
    expect(store.writing).toEqual([]);
  });

  it("refuses a place that is not in the student's room", async () => {
    const no = async (topic: string, section: string, place: string, input: unknown = { text: "a" }) => expect((await act.saveWritingAction("myp", topic, section, place, input)).ok).toBe(false);
    await no("algebra/two", "recall", "0");
    await no("algebra/one", "recall", "1");
    await no("algebra/one", "recall", "constructor");
    await no("algebra/one", "gone", "note");
    await no("algebra/one", "recall", "0", { text: 5 });
    course.extended = false;
    await no("algebra/one", "hard", "note");
    course.extended = true;
    good(await act.saveWritingAction("myp", "algebra/one", "hard", "note", { text: "mine" }));
    expect(store.writing).toHaveLength(1);
  });
});

describe("our own questions of one exam type", () => {
  beforeEach(() => {
    store.questions.push(...[4, 1, 3, 2, 5, 3].map((difficulty, i) => question(`o${i}`, { pattern: "m-optimise", difficulty })), question("x1", { pattern: "m-optimise", extended: true }), question("p1", { pattern: "m-optimise", mode: "paper" }), question("r1", { pattern: "m-optimise", mode: "ladder", rung: 5 }), question("v1", { pattern: "m-proof" }));
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ids = (res: any) => good(res).questions.map((q: Row) => q.id);

  it("gives a few, new ones first and easier before harder, with no answers in them", async () => {
    course.extended = false;
    store.marks.push({ userId: "u1", questionId: "o1", best: 1, max: 5 });
    const res = good(await act.typeQuestionsAction("myp", "algebra/one", "best"));
    expect(res.questions.map((q: Row) => q.difficulty)).toEqual([2, 3, 3, 4, 5]);
    expect(ids(res)).not.toContain("o1");
    expect(JSON.stringify(res)).not.toContain("SECRET");
    course.extended = true;
  });

  it("counts what this student holds, and never a mock or a closed rung", async () => {
    const room = good(await act.roomAction("myp", "algebra/one")).room;
    const ours = (id: string) => room.sections.find((s: Row) => s.id === id)?.type?.ours;
    expect([ours("best"), ours("prove")]).toEqual([7, 1]);
    for (let i = 0; i < 6; i += 1) for (const id of ids(await act.typeQuestionsAction("myp", "algebra/one", "best"))) expect(["p1", "r1", "v1"]).not.toContain(id);
  });

  it("opens only a type the student may read", async () => {
    course.extended = false;
    for (const id of ["prove", "idea", "gone"]) expect((await act.typeQuestionsAction("myp", "algebra/one", id)).ok).toBe(false);
    course.extended = true;
    expect(ids(await act.typeQuestionsAction("myp", "algebra/one", "prove"))).toEqual(["v1"]);
  });
});

describe("a remark on a question", () => {
  it("is kept, changed and taken away; an empty one leaves no row", async () => {
    const said = good(await act.remarkAction("myp", "q1", { feel: "ok", whys: ["slip", "nonsense"], note: " Watch the sign " }));
    expect(said.item).toMatchObject({ ref: "q1", topic: "algebra/one", title: "One", detail: "Question bank", feel: "ok", whys: ["slip"], note: "Watch the sign" });
    expect(said.saved).toBeNull();
    good(await act.remarkAction("myp", "q1", { feel: "later" }));
    expect(store.remarks).toEqual([{ userId: "u1", questionId: "q1", feel: "later", whys: [], note: null, highlights: [] }]);
    good(await act.remarkAction("myp", "q1", {}));
    expect(store.remarks).toEqual([]);
    expect(store.saved).toEqual([]);
  });

  it("starts spaced reviews on Struggling, and never moves a reminder the student chose", async () => {
    const said = good(await act.remarkAction("myp", "q1", { feel: "struggling" }));
    expect(inDays(said.saved.remindAt)).toBe(1);
    expect(store.saved[0]).toMatchObject({ kind: "question", ref: "q1", smart: true });
    good(await act.saveItemAction("myp", "question", "q2", "week"));
    expect(good(await act.remarkAction("myp", "q2", { feel: "struggling" })).saved).toBeNull();
    expect(inDays(store.saved[1].remindAt.toISOString())).toBe(7);
  });

  it("refuses what is not a remark, a question outside the course, and an unseen mock question", async () => {
    store.questions.push(question("p1", { mode: "paper", mock: "mock-1", topic: null }));
    for (const [ref, input] of [["q1", { feel: "great" }], ["q1", null], ["nope", { feel: "ok" }], ["p1", { feel: "ok" }]] as const) expect((await act.remarkAction("myp", ref, input)).ok).toBe(false);
    expect(store.remarks).toEqual([]);
  });
});
