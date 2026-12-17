import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The admin question actions against the rules: the second-person check
 * reads who marked the question checked from the audit trail, a live
 * question is never saved broken, and a restore puts back only the content
 * fields the audit row recorded.
 */

const db = {
  resQuestion: { findUnique: vi.fn(), update: vi.fn() },
  auditLog: { findFirst: vi.fn(), findUnique: vi.fn() },
};
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

const ctx = { userId: "u_reviewer", capabilities: new Set(["content.edit", "content.publish"]) };
vi.mock("../../shared", () => ({
  staff: vi.fn(async () => ctx),
  refresh: vi.fn(),
  failed: (error: unknown) => ({ ok: false, error: String(error) }),
}));
const mutateAs = vi.fn(async (_ctx: unknown, input: { run: (tx: typeof db) => unknown }) => input.run(db));
vi.mock("../../../_lib/audit", () => ({ mutateAs: (...args: [unknown, { run: (tx: typeof db) => unknown }]) => mutateAs(...args) }));

const { moveQuestionAction, restoreVersionAction, saveQuestionAction } = await import("../actions");
const { draftOf } = await import("@/lib/resources/draft");

const good = {
  id: "q1",
  code: "TST-01",
  mode: "paper",
  section: null,
  rung: null,
  angle: null,
  skill: null,
  criteria: [],
  difficulty: 2,
  calculator: false,
  stem: "Solve $x^2 - 5x + 6 = 0$.",
  parts: [{ label: "a", text: "Find $x$.", marks: 2, kind: "num", answer: [2, 3], check: { zeros: "x^2-5x+6" }, scheme: ["M1 Factorises", "A1 Both roots"], solution: "$(x-2)(x-3)=0$" }],
  steps: null,
  position: 1,
  productId: "p1",
  product: { slug: "test-practice" },
};

beforeEach(() => {
  vi.clearAllMocks();
  db.resQuestion.update.mockResolvedValue({ id: "q1" });
});

describe("moveQuestionAction", () => {
  it("refuses an approval by the person who marked it checked", async () => {
    db.resQuestion.findUnique.mockResolvedValue({ ...good, status: "checked" });
    db.auditLog.findFirst.mockResolvedValue({ actorId: "u_reviewer" });
    const result = await moveQuestionAction({ id: "q1", move: "approve" });
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/second person/) });
    expect(db.auditLog.findFirst.mock.calls[0][0].where).toMatchObject({ entityId: "q1", action: "resources.question.check" });
    expect(mutateAs).not.toHaveBeenCalled();
  });

  it("approves when someone else checked it, and audits the move", async () => {
    db.resQuestion.findUnique.mockResolvedValue({ ...good, status: "checked" });
    db.auditLog.findFirst.mockResolvedValue({ actorId: "u_author" });
    expect(await moveQuestionAction({ id: "q1", move: "approve" })).toEqual({ ok: true, done: "Approved" });
    expect(mutateAs.mock.calls[0][1]).toMatchObject({ action: "resources.question.approve", before: { status: "checked" }, after: { status: "approved" } });
    expect(db.resQuestion.update).toHaveBeenCalledWith(expect.objectContaining({ data: { status: "approved" } }));
  });
});

describe("saveQuestionAction", () => {
  it("never saves a live question that fails the computer check", async () => {
    db.resQuestion.findUnique.mockResolvedValue({ ...good, status: "published" });
    const broken = { ...draftOf({ ...good, mode: "paper", parts: good.parts as never }), parts: JSON.stringify([{ label: "a", text: "Find x.", marks: 2, kind: "num" }]) };
    const result = await saveQuestionAction("q1", broken);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/live/) });
    expect(mutateAs).not.toHaveBeenCalled();
  });

  it("sends a checked question back to draft when it is edited", async () => {
    db.resQuestion.findUnique.mockResolvedValue({ ...good, status: "checked" });
    const edited = { ...draftOf({ ...good, mode: "paper", parts: good.parts as never }), stem: "Solve $x^2 - 5x + 6 = 0$ for real $x$." };
    expect(await saveQuestionAction("q1", edited)).toMatchObject({ ok: true, status: "draft" });
    expect(mutateAs.mock.calls[0][1]).toMatchObject({ action: "resources.question.edit", after: { status: "draft" } });
  });
});

describe("restoreVersionAction", () => {
  it("puts back only the content fields the change recorded", async () => {
    db.auditLog.findUnique.mockResolvedValue({ id: "a1", entityType: "ResQuestion", entityId: "q1", beforeJson: { stem: "Old stem", status: "draft" }, createdAt: new Date() });
    db.resQuestion.findUnique.mockResolvedValue({ ...good, status: "draft" });
    expect(await restoreVersionAction("a1")).toEqual({ ok: true });
    expect(db.resQuestion.update.mock.calls[0][0].data).toEqual({ stem: "Old stem", status: "draft" });
  });

  it("refuses an entry that is not a question change", async () => {
    db.auditLog.findUnique.mockResolvedValue({ id: "a2", entityType: "ResProduct", entityId: "p1", beforeJson: {}, createdAt: new Date() });
    expect(await restoreVersionAction("a2")).toMatchObject({ ok: false });
  });
});
