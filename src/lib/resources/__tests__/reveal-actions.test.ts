import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Try first, then see" through the real suite actions, against a stand-in
 * database: what a student's browser is actually sent after Check, I'm stuck,
 * Show full solution, hand-in and give-up; that nothing of a part not yet open
 * is ever in the response; that tutors and `enabled: false` get today's full
 * results unchanged; and that a trial counts a solution only when one is
 * opened in full.
 */

type Row = Record<string, unknown>;
const store = {
  questions: [] as Row[],
  progress: new Map<string, unknown>(),
  executed: [] as unknown[][],
  org: null as Row | null,
  /** A ResMark row already stored for (u1, q1), e.g. from before this rule. */
  mark: null as Row | null,
};
const pk = (u: unknown, p: unknown) => `${u}:${p}`;
type Where = { userId_productId: { userId: string; productId: string } };
const keyOf = (w: Where) => pk(w.userId_productId.userId, w.userId_productId.productId);
const progress = {
  upsert: vi.fn(async ({ where, create }: { where: Where; create: { state: unknown } }) => {
    if (!store.progress.has(keyOf(where))) store.progress.set(keyOf(where), create.state);
  }),
  update: vi.fn(async ({ where, data }: { where: Where; data: { state: unknown } }) => {
    store.progress.set(keyOf(where), JSON.parse(JSON.stringify(data.state)));
  }),
  findUnique: vi.fn(async ({ where }: { where: Where }) => (store.progress.has(keyOf(where)) ? { state: store.progress.get(keyOf(where)) } : null)),
};
const executeRaw = vi.fn(async (_sql: TemplateStringsArray, ...values: unknown[]) => {
  store.executed.push(values);
  return 1;
});
const db = {
  resQuestion: {
    findMany: vi.fn(async ({ where }: { where: { id?: { in: string[] }; mode?: string; topic?: string } }) =>
      store.questions.filter((q) => (!where.id || where.id.in.includes(q.id as string)) && (!where.mode || q.mode === where.mode) && (!where.topic || q.topic === where.topic)),
    ),
  },
  resProduct: { findMany: vi.fn(async () => []) },
  resAccess: { count: vi.fn(async () => 0) },
  resOrg: { findUnique: vi.fn(async () => store.org) },
  resMark: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => store.mark) },
  resAttempt: {
    findMany: vi.fn(async () => []),
    create: vi.fn(async () => ({ id: "att1" })),
  },
  resProgress: progress,
  $executeRaw: executeRaw,
  $transaction: vi.fn(async (fn: (tx: unknown) => unknown) =>
    fn({
      $queryRaw: async (_sql: TemplateStringsArray, userId: string, productId: string) => [{ state: store.progress.get(pk(userId, productId)) }],
      $executeRaw: executeRaw,
      resProgress: progress,
      resAttempt: db.resAttempt,
    }),
  ),
};

const auth = vi.hoisted(() => ({ user: { id: "u1", accountType: "student" as string | null }, viewing: false }));
vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => auth.user), isViewingAs: vi.fn(async () => auth.viewing) }));
vi.mock("@/lib/rate-limit-shared", () => ({ sharedLimit: () => async () => false }));

const suite = vi.hoisted(() => ({ details: {} as Record<string, unknown> }));
vi.mock("@/lib/resources/suite", () => ({
  openSuite: vi.fn(async () => ({
    product: { id: "pool", slug: "dp-maths-aa-hl", kind: "suite", title: "AA HL", status: "published", details: suite.details, programme: "IB DP", code: "AA" },
    pool: { id: "pool", slug: "dp-maths-aa-hl", title: "AA HL", subject: "Mathematics", programme: "IB DP", code: "AA", details: {} },
    suite: { branches: [{ slug: "alg", title: "Algebra", topics: [{ slug: "seq", title: "Sequences", year: null, subtopics: [] }] }], skills: [], mocks: [] },
    years: [1, 2],
    extended: true,
    until: null,
    family: [{ slug: "dp-maths-aa-hl", title: "AA HL", years: [1, 2], tier: "extended", held: true, status: "published" }],
  })),
}));

const trial = vi.hoisted(() => ({ scope: null as unknown, allowed: null as null | ((ids: string[]) => Set<string>) }));
vi.mock("@/lib/resources/trial-gate", async (importOriginal) => {
  const real = await importOriginal<typeof import("../trial-gate")>();
  return {
    ...real,
    trialOf: vi.fn(async () => trial.scope),
    onlyOpened: vi.fn(async (_u: string, _t: unknown, qs: unknown[]) => qs),
    serveQuestions: vi.fn(async (_u: string, _t: unknown, qs: unknown[]) => ({ questions: qs, blocked: false })),
    solutionsAllowed: vi.fn(async (_u: string, _t: unknown, qs: { id: string }[]) => (trial.allowed ? trial.allowed(qs.map((q) => q.id)) : new Set(qs.map((q) => q.id)))),
  };
});

const actions = await import("@/app/(dashboard)/student/resources/suite-actions");
const { markQuestion } = await import("../marking");
const { toViewResult } = await import("../questions");
const gate = await import("../trial-gate");

const question = (id: string, mode = "bank", extra: Row = {}): Row => ({
  id,
  code: id.toUpperCase(),
  mode,
  section: null,
  rung: null,
  angle: null,
  skill: null,
  criteria: ["AO1"],
  difficulty: 3,
  calculator: false,
  stem: "A sequence.",
  steps: null,
  position: 0,
  topic: "alg/seq",
  skillPath: null,
  mock: null,
  year: null,
  pattern: null,
  paper: "P1",
  intents: [],
  parts: [
    { label: "a", text: "Find the sum.", marks: 2, kind: "num", answer: [6], hint: "Add the terms.", scheme: ["M1 SECRET-A-M adds the terms", "A1 SECRET-A-A 6"], solution: "SECRET-A-SOL" },
    { label: "b", text: "Find the product.", marks: 2, kind: "num", answer: [12], scheme: ["M1 SECRET-B-M multiplies", "A1 SECRET-B-A 12"], solution: "SECRET-B-SOL" },
    { label: "c", text: "Show that it is even.", marks: 2, kind: "self", scheme: ["M1 SECRET-C-M writes n = 2k", "A1 SECRET-C-A concludes"], solution: "SECRET-C-SOL" },
  ],
  ...extra,
});

const SECRETS = (labels: string[]) => labels.flatMap((l) => [`SECRET-${l}-M`, `SECRET-${l}-A`, `SECRET-${l}-SOL`]);
const json = (x: unknown) => JSON.stringify(x);
const stateOf = () => store.progress.get(pk("u1", "pool")) as { q: Record<string, { p: Record<string, { r?: string; g?: number; t: number }> }>; log: unknown[]; sv: Record<string, number> } | undefined;
/** The question was served a while ago: the time check is not what these tests are about. */
const servedLongAgo = (ids: string[]) => store.progress.set(pk("u1", "pool"), { q: {}, sv: Object.fromEntries(ids.map((id) => [id, Date.now() - 600_000])), w: [], lr: 0, log: [], n: 0, nw: 0, fu: null });

type Ok = { ok: true; result: ReturnType<typeof toViewResult> & { giveUp?: boolean }; notice: string | null };
const ok = (res: unknown) => {
  expect((res as { ok: boolean }).ok, json(res)).toBe(true);
  return res as Ok;
};

beforeEach(() => {
  store.questions = [question("q1"), question("m1", "mastery"), question("m2", "mastery")];
  store.progress = new Map();
  store.executed = [];
  store.org = null;
  store.mark = null;
  auth.user = { id: "u1", accountType: "student" };
  auth.viewing = false;
  suite.details = {};
  trial.scope = null;
  trial.allowed = null;
  vi.clearAllMocks();
  servedLongAgo(["q1", "m1", "m2"]);
});

describe("bank and Paper 3: one question checked at a time", () => {
  it("marks only the attempted part and sends nothing of any part not open", async () => {
    const res = ok(await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "5" }));
    expect(res.result.parts.map((p) => p.reveal?.stage)).toEqual(["retry", "open", "open"]);
    for (const secret of SECRETS(["A", "B", "C"])) expect(json(res)).not.toContain(secret);
    expect(res.result.parts[0]).toMatchObject({ expectedHtml: null, solutionHtml: "", scheme: [], claimable: [] });
  });

  it("wrong twice: the method step only; Show full solution: that part, never the next", async () => {
    await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "5" });
    const method = ok(await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "7" }));
    expect(method.result.parts[0].reveal?.stage).toBe("method");
    expect(json(method)).toContain("SECRET-A-M");
    for (const secret of ["SECRET-A-A", "SECRET-A-SOL", ...SECRETS(["B", "C"])]) expect(json(method)).not.toContain(secret);

    const full = ok(await actions.revealSuitePartAction("dp-maths-aa-hl", "q1", { part: "a", how: "full", answers: { a: "7" } }));
    expect(full.result.parts[0].reveal?.stage).toBe("full");
    expect(json(full)).toContain("SECRET-A-SOL");
    expect(json(full)).toContain("SECRET-A-A");
    for (const secret of SECRETS(["B", "C"])) expect(json(full)).not.toContain(secret);
    expect(stateOf()?.log.map((row) => (row as unknown[])[3])).toEqual(["w", "f"]);
  });

  it("right first time: marks and scheme lines, the worked solution only on request", async () => {
    const res = ok(await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "6" }));
    expect(res.result.parts[0]).toMatchObject({ got: 2, reveal: { stage: "scheme", route: "correct" } });
    expect(json(res)).toContain("SECRET-A-A");
    expect(json(res)).not.toContain("SECRET-A-SOL");
  });

  it("the bank keeps each part's first try: stuck before trying adds 0, and the stored mark only rises", async () => {
    await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "6" });
    expect(store.executed.at(-1)).toEqual(expect.arrayContaining(["u1", "q1", 2, 6]));
    const stuck = ok(await actions.revealSuitePartAction("dp-maths-aa-hl", "q1", { part: "b", how: "stuck", answers: { a: "6" } }));
    expect(stuck.result.parts[1]).toMatchObject({ got: 0, reveal: { stage: "method", route: "stuck" } });
    expect(store.executed.at(-1)).toEqual(expect.arrayContaining(["u1", "q1", 2, 6]));
    expect(json(stuck)).not.toContain("SECRET-B-A");
    expect(json(stuck)).not.toContain("SECRET-C");
    // A later right answer on b is shown, but the counted mark does not move.
    const again = ok(await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "6", b: "12" }));
    expect(again.result.parts[1].reveal?.stage).toBe("method");
    expect(stateOf()?.q.q1.p.b.g).toBe(0);
  });

  it("a stored bank mark from before (no reveal record) is never raised by a remembered answer", async () => {
    store.mark = { id: "old" };
    const res = ok(await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "6", b: "12" }));
    expect(res.result.parts[0].reveal?.route).toBe("correct");
    expect(store.executed.some((values) => values.includes("q1"))).toBe(false);
    expect((stateOf()?.q.q1 as { k?: number }).k).toBe(0);
  });

  it("a question forgotten by prune but stored in the bank keeps its stored mark", async () => {
    await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "5" });
    expect(store.executed.at(-1)).toEqual(expect.arrayContaining(["u1", "q1", 0, 6]));
    const writes = store.executed.length;
    // Pruned: the reveal record of q1 is gone, the ResMark row stays.
    delete stateOf()!.q.q1;
    store.mark = { id: "kept" };
    await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "6", b: "12" });
    expect(store.executed.length).toBe(writes);
  });

  it("the stored bank mark is the first tries and never takes the larger of old and new", async () => {
    await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "5" });
    await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "6", b: "12" });
    expect(store.executed.at(-1)).toEqual(expect.arrayContaining(["u1", "q1", 2, 6]));
    expect(stateOf()?.q.q1.p.a.g).toBe(0);
  });

  it("checking guesses again on a spent part says nothing: no correctness, no marking", async () => {
    await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "5" });
    await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "7" });
    const guess = ok(await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "6" }));
    expect(guess.result.parts[0]).toMatchObject({ correct: false, got: 0, note: null, reveal: { stage: "method", route: "second-try" } });
    expect(json(guess)).not.toContain("SECRET-A-A");
    expect(stateOf()?.q.q1.p.a).toMatchObject({ r: "w", g: 0 });
    const wrong = ok(await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "9" }));
    // A right guess and a wrong one look the same.
    const said = (p: Ok["result"]["parts"][number]) => ({ correct: p.correct, got: p.got, note: p.note, scheme: p.scheme, claimable: p.claimable, reveal: p.reveal });
    expect(said(wrong.result.parts[0])).toEqual(said(guess.result.parts[0]));
    expect(wrong.result.got).toBe(guess.result.got);
  });

  it("a self-marked part opens once working is written or it is done on paper; blind ticks are ignored", async () => {
    const blind = ok(await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "5" }, { c: [0, 1] }));
    expect(blind.result.parts[2].reveal?.stage).toBe("open");
    const paper = ok(await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "5" }, { c: [0, 1] }, ["c"]));
    expect(paper.result.parts[2]).toMatchObject({ got: 0, reveal: { stage: "scheme", route: "self" } });
    expect(json(paper)).toContain("SECRET-C-A");
    expect(json(paper)).not.toContain("SECRET-C-SOL");
    // Now the lines are open, ticking them scores as before.
    const ticked = ok(await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "5" }, { c: [0, 1] }, ["c"]));
    expect(ticked.result.parts[2].got).toBe(2);
  });

  it("records when the bank was served, and says the rule is on", async () => {
    store.progress = new Map();
    const res = (await actions.bankQuestionsAction("dp-maths-aa-hl", "alg/seq")) as { ok: true; reveal: boolean; questions: unknown[] };
    expect(res.ok).toBe(true);
    expect(res.reveal).toBe(true);
    expect(json(res.questions)).not.toContain("SECRET");
    expect(stateOf()?.sv.q1).toBeGreaterThan(Date.now() - 5000);
    // Checked straight away and wrong twice: the reveal is logged as weak.
    await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "5" });
    await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "7" });
    expect(stateOf()?.log).toEqual([[expect.any(Number), "q1", "a", "w", 1]]);
  });
});

describe("unchanged for everyone else", () => {
  const legacy = (answers: Record<string, string>) => {
    const q = store.questions[0] as never;
    return toViewResult(markQuestion(q, answers, {}), q);
  };

  it("enabled: false restores today's behaviour exactly, and writes no reveal state", async () => {
    suite.details = { reveal: { enabled: false } };
    store.progress = new Map();
    const res = ok(await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "5" }));
    expect(res.result).toEqual(legacy({ a: "5" }));
    expect(json(res)).toContain("SECRET-B-SOL");
    expect(store.progress.size).toBe(0);
    expect(((await actions.bankQuestionsAction("dp-maths-aa-hl", "alg/seq")) as { reveal: boolean }).reveal).toBe(false);
    expect((await actions.revealSuitePartAction("dp-maths-aa-hl", "q1", { part: "a", how: "stuck" })).ok).toBe(false);
  });

  it("tutors, staff, staff viewing as a student and approved schools see everything after Check", async () => {
    for (const setup of [
      () => (auth.user = { id: "u1", accountType: "tutor" }),
      () => (auth.user = { id: "u1", accountType: null }),
      () => (auth.viewing = true),
      () => (store.org = { status: "approved" }),
    ]) {
      auth.user = { id: "u1", accountType: "student" };
      auth.viewing = false;
      store.org = null;
      setup();
      const res = ok(await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "5" }));
      expect(res.result).toEqual(legacy({ a: "5" }));
    }
  });
});

describe("rungs and mastery sets: hand in, then the same rules", () => {
  it("a blank part is not marked and stays open; give-up opens a mastery question's shut parts", async () => {
    const res = (await actions.submitSuiteSetAction({ slug: "dp-maths-aa-hl", kind: "mastery", ids: ["m1", "m2"], answers: { m1: { a: "6" }, m2: {} } })) as {
      ok: true;
      results: Ok["result"][];
      score: number;
    };
    expect(res.ok).toBe(true);
    expect(res.score).toBe(2);
    expect(res.results[0].parts.map((p) => p.reveal?.stage)).toEqual(["scheme", "open", "open"]);
    expect(res.results[1].parts.every((p) => p.reveal?.stage === "open")).toBe(true);
    expect(res.results[1].giveUp).toBe(true);
    for (const secret of SECRETS(["B", "C"])) expect(json(res)).not.toContain(secret);
    expect(json(res.results[1])).not.toContain("SECRET");

    // In a mastery set an untried part opens only through give-up.
    expect((await actions.revealSuitePartAction("dp-maths-aa-hl", "m2", { part: "a", how: "stuck" })).ok).toBe(false);
    const gave = ok(await actions.revealSuitePartAction("dp-maths-aa-hl", "m2", { how: "give-up" }));
    expect(gave.result.parts.every((p) => p.reveal?.stage === "full")).toBe(true);
    expect(json(gave)).toContain("SECRET-B-SOL");
    expect(gave.result.giveUp).toBe(false);
  });

  it("after hand-in a wrong part gets one more try on its own, without touching the set's score", async () => {
    await actions.submitSuiteSetAction({ slug: "dp-maths-aa-hl", kind: "mastery", ids: ["m1"], answers: { m1: { a: "5" } } });
    const created = db.resAttempt.create.mock.calls.length;
    const again = ok(await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "m1", { a: "6" }));
    expect(again.result.parts[0].reveal?.stage).toBe("scheme");
    expect(db.resAttempt.create.mock.calls.length).toBe(created);
    expect(stateOf()?.q.m1.p.a.g).toBe(0);
  });
});

describe("a trial counts a worked solution only when one is opened in full", () => {
  it("scheme lines and the method step cost nothing; Show full solution costs one", async () => {
    trial.scope = { productId: "p-trial", slug: "t", priceUsd: 35, limits: {}, paid: { standard: [], extended: [] }, href: "/resources/x/", message: "Your 7-day trial has opened its share of this course." };
    const solutions = vi.mocked(gate.solutionsAllowed);
    await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "6" });
    await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "6", b: "1" });
    await actions.checkSuiteQuestionAction("dp-maths-aa-hl", "q1", { a: "6", b: "2" });
    expect(solutions).not.toHaveBeenCalled();
    await actions.revealSuitePartAction("dp-maths-aa-hl", "q1", { part: "a", how: "full", answers: { a: "6" } });
    expect(solutions).toHaveBeenCalledTimes(1);

    // Past the trial's share: the solution is the trial's note, and the answer stays shut.
    trial.allowed = () => new Set();
    const held = ok(await actions.revealSuitePartAction("dp-maths-aa-hl", "q1", { part: "b", how: "full", answers: { a: "6", b: "2" } }));
    expect(held.result.parts[1].reveal).toMatchObject({ stage: "full", withheld: true });
    expect(held.result.parts[1].solutionHtml).toContain("Your 7-day trial");
    expect(json(held)).not.toContain("SECRET-B-SOL");
    expect(json(held)).not.toContain("SECRET-B-A");
    expect(json(held)).not.toContain("SECRET-A-SOL");
  });
});
