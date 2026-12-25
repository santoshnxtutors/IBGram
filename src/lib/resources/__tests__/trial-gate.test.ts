import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The trial gate against a stand-in database: who is limited on a suite, and
 * that what a trial opens is counted on its ResProgress row and held to the
 * limits across calls.
 */

type Row = Record<string, unknown>;
const store: { products: Row[]; access: Row[]; progress: Map<string, unknown>; questions: Row[]; orders: Row[] } = {
  products: [],
  access: [],
  progress: new Map(),
  questions: [],
  orders: [],
};
const pk = (userId: unknown, productId: unknown) => `${userId}:${productId}`;
const keyOf = (where: { userId_productId: { userId: string; productId: string } }) => pk(where.userId_productId.userId, where.userId_productId.productId);

const progress = {
  upsert: vi.fn(async ({ where, create }: { where: { userId_productId: { userId: string; productId: string } }; create: { state: unknown } }) => {
    if (!store.progress.has(keyOf(where))) store.progress.set(keyOf(where), create.state);
  }),
  update: vi.fn(async ({ where, data }: { where: { userId_productId: { userId: string; productId: string } }; data: { state: unknown } }) => {
    store.progress.set(keyOf(where), JSON.parse(JSON.stringify(data.state)));
  }),
  findUnique: vi.fn(async ({ where }: { where: { userId_productId: { userId: string; productId: string } } }) =>
    store.progress.has(keyOf(where)) ? { state: store.progress.get(keyOf(where)) } : null,
  ),
};
const db = {
  resProduct: {
    findMany: vi.fn(async ({ where }: { where?: { slug?: { in: string[] } } } = {}) => store.products.filter((p) => !where?.slug || where.slug.in.includes(p.slug as string))),
  },
  resAccess: {
    count: vi.fn(async ({ where }: { where: { userId: string; scope: { in: string[] } } }) =>
      store.access.filter((a) => a.userId === where.userId && where.scope.in.includes(a.scope as string)).length,
    ),
    findMany: vi.fn(async ({ where }: { where: { userId: string; scope: { in: string[] } } }) =>
      store.access.filter((a) => a.userId === where.userId && where.scope.in.includes(a.scope as string)).map((a) => ({ validUntil: null, source: "payment", orderId: null, ...a })),
    ),
  },
  resOrder: {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => store.orders.find((o) => o.id === where.id) ?? null),
  },
  resQuestion: {
    findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => store.questions.filter((q) => where.id.in.includes(q.id as string))),
  },
  resProgress: progress,
  $transaction: vi.fn(async (fn: (tx: unknown) => unknown) =>
    fn({
      $queryRaw: async (_sql: TemplateStringsArray, userId: string, productId: string) => [{ state: store.progress.get(pk(userId, productId)) }],
      resProgress: progress,
    }),
  ),
};

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth/server", () => ({ isViewingAs: vi.fn(async () => false) }));
vi.mock("@/lib/rate-limit-shared", () => ({ sharedLimit: () => async () => false }));

const { trialOf, serveQuestions, solutionsAllowed, openMock, onlyOpened, withheld, trialSummary } = await import("../trial-gate");
type Open = Parameters<typeof trialOf>[1];

const open = {
  product: { id: "p-hl", slug: "dp-maths-aa-hl", kind: "suite", title: "AA HL", status: "published", details: {}, programme: "IB DP", code: "AA" },
  pool: { id: "p-hl", slug: "dp-maths-aa-hl", title: "AA HL", subject: "Mathematics", programme: "IB DP", code: "AA" },
  suite: { branches: [], skills: [], mocks: [] },
  years: [1, 2],
  extended: true,
  until: null,
  family: [
    { slug: "dp-maths-aa-hl", title: "AA HL", years: [1, 2], tier: "extended", held: true, status: "published" },
    { slug: "dp-maths-aa-sl", title: "AA SL", years: [1, 2], tier: "standard", held: true, status: "published" },
  ],
} as unknown as Open;

const student = { id: "u1", accountType: "student" };
const question = (id: string, topic: string, extra: Row = {}) =>
  ({ id, code: id, mode: "bank", section: null, rung: null, angle: null, skill: null, criteria: [], difficulty: 3, calculator: false, stem: "", parts: [], steps: null, position: 0, topic, year: null, paper: "P1", ...extra }) as never;

beforeEach(() => {
  store.products = [
    { id: "p-hl", slug: "dp-maths-aa-hl", details: { includes: ["dp-maths-aa-sl"] }, priceUsd: 199 },
    { id: "p-sl", slug: "dp-maths-aa-sl", details: { pool: "dp-maths-aa-hl", tier: "standard" }, priceUsd: 139 },
    { id: "p-trial", slug: "dp-maths-aa-trial", details: { includes: ["dp-maths-aa-hl", "dp-maths-aa-sl"], trial: { course: "dp-maths-aa", limits: { mocks: 1 } } }, priceUsd: 35 },
  ];
  store.access = [{ userId: "u1", scope: "product:dp-maths-aa-trial" }];
  store.progress = new Map();
  store.questions = [];
  store.orders = [];
  vi.clearAllMocks();
});

describe("trialOf", () => {
  it("limits a student whose only access is the trial, with the trial's message and link", async () => {
    const trial = await trialOf(student, open);
    expect(trial).toMatchObject({ productId: "p-trial", slug: "dp-maths-aa-trial", href: "/resources/dp-maths-aa-hl/", limits: { maxQuestions: 150, mocks: 1 } });
    expect(trial?.message).toContain("your $35 counts towards it");
  });

  it("does not limit a student who also bought the full course", async () => {
    store.access.push({ userId: "u1", scope: "product:dp-maths-aa-hl" });
    expect(await trialOf(student, open)).toBeNull();
  });

  it("asks one count, and nothing more, of a learner who never had a trial", async () => {
    store.access = [{ userId: "u1", scope: "product:dp-maths-aa-hl" }];
    expect(await trialOf(student, open)).toBeNull();
    expect(db.resAccess.count).toHaveBeenCalledTimes(1);
    expect(db.resAccess.findMany).not.toHaveBeenCalled();
  });

  it("quotes what the learner paid: the dollar order, else today's price", async () => {
    store.access = [{ userId: "u1", scope: "product:dp-maths-aa-trial", orderId: "o1" }];
    store.orders = [{ id: "o1", currency: "USD", amount: 29, status: "paid" }];
    expect((await trialOf(student, open))?.message).toContain("your $29 counts");
    store.orders = [{ id: "o1", currency: "INR", amount: 2999, status: "paid" }];
    expect((await trialOf(student, open))?.message).toContain("your $35 counts");
  });

  it("does not limit tutors or staff", async () => {
    store.access.push({ userId: "u2", scope: "product:dp-maths-aa-trial" }, { userId: "u3", scope: "product:dp-maths-aa-trial" });
    expect(await trialOf({ id: "u2", accountType: "tutor" }, open)).toBeNull();
    expect(await trialOf({ id: "u3", accountType: null }, open)).toBeNull();
  });
});

describe("serving under the limits", () => {
  it("sends 5 of a topic, the same 5 again, and counts them on the trial's row", async () => {
    const trial = (await trialOf(student, open))!;
    const topic = Array.from({ length: 9 }, (_, i) => question(`q${i}`, "sl-1/sl-1-1"));
    const first = await serveQuestions("u1", trial, topic);
    expect(first.questions.map((q: { id: string }) => q.id)).toEqual(["q0", "q1", "q2", "q3", "q4"]);
    expect(first.blocked).toBe(true);
    const again = await serveQuestions("u1", trial, topic);
    expect(again.questions).toHaveLength(5);
    expect((await trialSummary("u1", trial)).questions).toBe(5);
    // Only questions sent may be checked or handed in.
    expect((await onlyOpened("u1", trial, topic)).map((q: { id: string }) => q.id)).toEqual(["q0", "q1", "q2", "q3", "q4"]);
  });

  it("holds solutions to the cap and opens one mock", async () => {
    const trial = (await trialOf(student, open))!;
    const limited = { ...trial, limits: { ...trial.limits, maxSolutions: 2 } };
    const set = [question("a", "t"), question("b", "t"), question("c", "t")];
    expect([...(await solutionsAllowed("u1", limited, set))]).toEqual(["a", "b"]);
    expect(await openMock("u1", trial, { key: "hl-mock-1-p1", year: null, tier: "extended" })).toBe(true);
    expect(await openMock("u1", trial, { key: "hl-mock-1-p1", year: null, tier: "extended" })).toBe(true);
    expect(await openMock("u1", trial, { key: "hl-mock-2-p1", year: null, tier: "extended" })).toBe(false);
  });

  it("does not count what a bought SL already opens", async () => {
    store.access.push({ userId: "u1", scope: "product:dp-maths-aa-sl" });
    const trial = (await trialOf(student, open))!;
    expect(trial.paid).toEqual({ standard: [1, 2], extended: [] });
    store.questions = [
      ...Array.from({ length: 8 }, (_, i) => ({ id: `sl${i}`, extended: false, year: null })),
      ...Array.from({ length: 8 }, (_, i) => ({ id: `hl${i}`, extended: true, year: null })),
    ];
    const set = [...Array.from({ length: 8 }, (_, i) => question(`sl${i}`, "t")), ...Array.from({ length: 8 }, (_, i) => question(`hl${i}`, "t"))];
    const out = await serveQuestions("u1", trial, set);
    expect(out.questions).toHaveLength(13);
    expect((await trialSummary("u1", trial)).questions).toBe(5);
    // SL mocks are the learner's own; an HL mock is the trial's.
    expect(await openMock("u1", trial, { key: "sl-mock-1-p1", year: null, tier: "standard" })).toBe(true);
    expect((await trialSummary("u1", trial)).mocks).toBe(0);
  });

  it("survives two first-ever calls racing to create the usage row", async () => {
    const trial = (await trialOf(student, open))!;
    progress.upsert.mockRejectedValueOnce(Object.assign(new Error("Unique constraint"), { code: "P2002" }));
    store.progress.set(pk("u1", "p-trial"), { q: {}, s: [], m: [] });
    const out = await serveQuestions("u1", trial, [question("q1", "t")]);
    expect(out.questions).toHaveLength(1);
  });

  it("withholds the answer, solution and mark scheme with the message and link", () => {
    const view = { id: "a", code: "a", got: 1, max: 2, parts: [{ label: "a", kind: "num", criterion: null, got: 1, max: 2, correct: false, given: "3", note: null, claimable: [true], solutionHtml: "<p>x</p>", expectedHtml: "4", scheme: [{ code: "M1", marks: 1, text: "t", html: "t" }] }] };
    const out = withheld(view as never, { href: "/resources/dp-maths-aa-hl/", message: "Your 7-day trial has opened its share of this course." });
    expect(out.parts[0]).toMatchObject({ got: 1, expectedHtml: null, scheme: [], claimable: [] });
    expect(out.parts[0].solutionHtml).toContain('href="/resources/dp-maths-aa-hl/"');
  });
});
