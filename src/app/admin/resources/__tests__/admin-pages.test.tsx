import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Resources admin screens, RENDERED: Questions, one question's editor,
 * the review queue, reports and the tree. A typecheck proves they compile;
 * this proves they draw, with the controls each person should and should not
 * see, and that a missing table is a sentence rather than a 500.
 */

const db = vi.hoisted(() => ({
  resProduct: { findMany: vi.fn() },
  resQuestion: { findMany: vi.fn(), findUnique: vi.fn(), count: vi.fn() },
  resReport: { findMany: vi.fn(), count: vi.fn() },
  resOrg: { count: vi.fn() },
  resAttempt: { groupBy: vi.fn(), findMany: vi.fn() },
  resMark: { groupBy: vi.fn() },
  auditLog: { findMany: vi.fn() },
}));
const h = vi.hoisted(() => ({ requireCapability: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({ requireCapability: h.requireCapability, getStaffContext: vi.fn() }));
vi.mock("../ResourcesNav", () => ({ ResourcesNav: ({ active }: { active: string }) => <nav data-tab={active} /> }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/admin/resources",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
}));

const QuestionsPage = (await import("../questions/page")).default;
const EditorPage = (await import("../questions/[id]/page")).default;
const ReviewPage = (await import("../review/page")).default;
const ReportsPage = (await import("../reports/page")).default;
const TreePage = (await import("../tree/page")).default;

const html = (element: React.ReactElement) => renderToString(element).replace(/<!-- -->/g, "");
const editor = { userId: "u_ed", capabilities: new Set(["content.edit"]) };
const reviewer = { userId: "u_rev", capabilities: new Set(["content.edit", "content.publish"]) };

const parts = [{ label: "a", text: "Find $x$.", marks: 2, kind: "num", answer: [2, 3], check: { zeros: "x^2-5x+6" }, scheme: ["M1 Factorises", "A1 Both roots"], solution: "$(x-2)(x-3)=0$" }];
const listRow = (over: Record<string, unknown> = {}) => ({
  id: "q1",
  code: "IB-AA-SL-P1-01",
  mode: "paper",
  section: "Section A",
  rung: null,
  angle: null,
  skill: "Quadratics",
  criteria: [],
  status: "checked",
  updatedAt: new Date("2026-12-16T10:00:00Z"),
  product: { title: "IB Maths AA SL Mock: Paper 1" },
  _count: { reports: 1 },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCapability.mockResolvedValue(reviewer);
});

describe("/admin/resources/questions", () => {
  it("lists questions with their status, open reports and the saved views", async () => {
    db.resProduct.findMany.mockResolvedValue([{ id: "p1", title: "IB Maths AA SL Mock: Paper 1", slug: "aa-sl" }]);
    db.resQuestion.findMany.mockResolvedValue([listRow()]);
    const page = html(await QuestionsPage({ searchParams: Promise.resolve({ status: "checked", q: "quad" }) }));

    expect(page).toContain("IB-AA-SL-P1-01");
    expect(page).toContain("1 report");
    expect(page).toContain("Awaiting review");
    expect(page).toContain("New question");
    expect(page).toContain('href="/admin/resources/questions/q1"');
    const where = db.resQuestion.findMany.mock.calls[0][0].where;
    expect(where.status).toBe("checked");
    expect(where.OR[0]).toEqual({ code: { contains: "quad", mode: "insensitive" } });
  });

  it("ignores a status that is not one", async () => {
    db.resProduct.findMany.mockResolvedValue([]);
    db.resQuestion.findMany.mockResolvedValue([]);
    const page = html(await QuestionsPage({ searchParams: Promise.resolve({ status: "everything" }) }));
    expect(db.resQuestion.findMany.mock.calls[0][0].where).not.toHaveProperty("status");
    expect(page).toContain("No questions match");
  });

  it("says the tables are missing instead of failing", async () => {
    db.resProduct.findMany.mockRejectedValue(Object.assign(new Error("missing"), { code: "P2021" }));
    db.resQuestion.findMany.mockResolvedValue([]);
    expect(html(await QuestionsPage({ searchParams: Promise.resolve({}) }))).toContain("could not load");
  });
});

describe("/admin/resources/questions/[id]", () => {
  const question = {
    id: "q1",
    code: "IB-AA-SL-P1-01",
    mode: "paper",
    section: "Section A",
    rung: null,
    angle: null,
    skill: "Quadratics",
    criteria: [],
    difficulty: 2,
    calculator: false,
    stem: "Solve $x^2 - 5x + 6 = 0$.",
    parts,
    steps: null,
    position: 1,
    status: "checked",
    product: { id: "p1", slug: "aa-sl", title: "IB Maths AA SL Mock: Paper 1" },
    reports: [{ id: "r1", part: "a", message: "The second root looks wrong.", createdAt: new Date("2026-12-16T09:00:00Z"), user: { email: "kid@example.com" } }],
  };

  beforeEach(() => {
    db.resQuestion.findUnique.mockResolvedValue(question);
    db.auditLog.findMany.mockResolvedValue([
      { id: "a2", action: "resources.question.check", createdAt: new Date("2026-12-16T11:00:00Z"), beforeJson: { status: "draft" }, metadata: { reason: null }, actor: { email: "author@ibgram.com" } },
      { id: "a1", action: "resources.question.edit", createdAt: new Date("2026-12-16T10:00:00Z"), beforeJson: { stem: "Old stem" }, metadata: {}, actor: { email: "author@ibgram.com" } },
    ]);
  });

  it("shows the student's card, the computer check, the reviewer's moves, reports and history", async () => {
    const page = html(await EditorPage({ params: Promise.resolve({ id: "q1" }) }));
    expect(page).toContain("What a student sees");
    expect(page).toContain("Computer check passed");
    expect(page).toContain('id="q-q1"');
    expect(page).toContain("Approve");
    expect(page).toContain("Send back");
    expect(page).not.toContain("Mark checked");
    expect(page).toContain("The second root looks wrong.");
    expect(page).toContain("Marked checked");
    expect(page).toContain("Restore what this changed");
  });

  it("offers an editor no review moves on a checked question", async () => {
    h.requireCapability.mockResolvedValue(editor);
    const page = html(await EditorPage({ params: Promise.resolve({ id: "q1" }) }));
    expect(page).not.toContain(">Approve<");
    expect(page).toContain("Nothing for you to move here.");
  });

  it("asks for publish rights before an editor changes a live question", async () => {
    h.requireCapability.mockResolvedValue(editor);
    db.resQuestion.findUnique.mockResolvedValue({ ...question, status: "published" });
    const page = html(await EditorPage({ params: Promise.resolve({ id: "q1" }) }));
    expect(page).toContain("needs publish rights");
    expect(page).not.toContain("Restore what this changed");
  });

  it("lists the computer check's problems for a broken question", async () => {
    db.resQuestion.findUnique.mockResolvedValue({ ...question, status: "draft", parts: [{ label: "a", text: "Find x.", marks: 2, kind: "num" }] });
    expect(html(await EditorPage({ params: Promise.resolve({ id: "q1" }) }))).toMatch(/problems? for the computer check/);
  });
});

describe("/admin/resources/review", () => {
  it("shows checked questions oldest first, then approved ones", async () => {
    db.resQuestion.findMany.mockResolvedValueOnce([listRow()]).mockResolvedValueOnce([listRow({ id: "q2", code: "IB-AA-SL-P1-02", status: "approved", _count: { reports: 0 } })]);
    const page = html(await ReviewPage());
    expect(page).toContain("Checked, waiting for approval (1)");
    expect(page).toContain("Approved, waiting to go live (1)");
    expect(page).toContain("IB-AA-SL-P1-02");
    expect(db.resQuestion.findMany.mock.calls[0][0]).toMatchObject({ where: { status: "checked" }, orderBy: { updatedAt: "asc" } });
  });
});

describe("/admin/resources/reports", () => {
  it("lists open reports and the usage tables", async () => {
    db.resReport.findMany.mockResolvedValue([
      { id: "r1", part: null, message: "Typo in the stem.", createdAt: new Date("2026-12-16T09:00:00Z"), user: null, question: { id: "q1", code: "IB-AA-SL-P1-01", product: { title: "IB Maths AA SL Mock: Paper 1" } } },
    ]);
    db.resProduct.findMany.mockResolvedValue([{ id: "p1", title: "Algebra Bank: ladders" }]);
    db.resAttempt.groupBy.mockResolvedValue([{ productId: "p1", kind: "rung", _count: { _all: 4 }, _avg: { score: 3, max: 4 } }]);
    db.resAttempt.findMany.mockResolvedValue([
      { productId: "p1", rung: 1, score: 4, max: 5 },
      { productId: "p1", rung: 1, score: 2, max: 5 },
    ]);
    db.resMark.groupBy.mockResolvedValue([]);
    const page = html(await ReportsPage());
    expect(page).toContain("Typo in the stem.");
    expect(page).toContain("IB-AA-SL-P1-01");
    expect(page).toContain("Algebra Bank");
    expect(page).toContain("75%");
    expect(page).toContain("L1");
    expect(page).toContain("50%");
  });
});

describe("/admin/resources/tree", () => {
  it("groups each resource's questions by mode and section with status counts", async () => {
    db.resProduct.findMany.mockResolvedValue([
      {
        id: "p1",
        title: "Algebra Bank: ladders",
        kind: "bank",
        status: "published",
        questions: [
          { id: "q1", code: "ALG-L1-01", mode: "ladder", section: null, rung: 1, angle: null, status: "published", _count: { reports: 0 } },
          { id: "q2", code: "ALG-L1-02", mode: "ladder", section: null, rung: 1, angle: null, status: "draft", _count: { reports: 2 } },
        ],
      },
      { id: "p2", title: "IA Toolkit", kind: "toolkit", status: "published", questions: [] },
    ]);
    const page = html(await TreePage());
    expect(page).toContain("Rung 1");
    expect(page).toContain("ALG-L1-02");
    expect(page).toContain("A document resource");
  });
});

describe("ResourcesNav", () => {
  it("shows the waiting counts", async () => {
    vi.doUnmock("../ResourcesNav");
    vi.resetModules();
    const { ResourcesNav } = await import("../ResourcesNav");
    db.resQuestion.count.mockResolvedValue(3);
    db.resReport.count.mockResolvedValue(0);
    db.resOrg.count.mockResolvedValue(2);
    const nav = html(await ResourcesNav({ active: "review" }));
    expect(nav).toContain("Review queue");
    expect(nav).toContain(">3<");
    expect(nav).toContain("Team licences");
    expect(nav).toContain(">2<");
    expect(nav).toContain('aria-current="page"');
  });
});
