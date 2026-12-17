import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Report a mistake": only from a resource the student can open, only about
 * a published question in it, 10–1,000 characters, ten a day, and a repeat
 * while the first is open is thanked without a second row.
 */

const db = {
  resProduct: { findFirst: vi.fn() },
  resQuestion: { findFirst: vi.fn() },
  resReport: { findFirst: vi.fn(), count: vi.fn(), create: vi.fn() },
};
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
const user = vi.fn();
vi.mock("@/lib/auth/server", () => ({ getServerUser: () => user() }));
const access = vi.fn();
vi.mock("@/lib/resources/access", () => ({ accessTo: (...args: unknown[]) => access(...args) }));

const { reportMistakeAction } = await import("../actions");

const MESSAGE = "The answer to (b) should be -2, not 2.";

beforeEach(() => {
  vi.clearAllMocks();
  user.mockResolvedValue({ id: "u_1" });
  access.mockResolvedValue({ scope: "all" });
  db.resProduct.findFirst.mockResolvedValue({ id: "p1", slug: "ib-aa-sl-mock", kind: "mock" });
  db.resQuestion.findFirst.mockResolvedValue({ id: "q1", parts: [{ label: "a" }, { label: "b" }] });
  db.resReport.findFirst.mockResolvedValue(null);
  db.resReport.count.mockResolvedValue(0);
  db.resReport.create.mockResolvedValue({ id: "r1" });
});

describe("reportMistakeAction", () => {
  it("stores the report against the question and the part", async () => {
    expect(await reportMistakeAction("ib-aa-sl-mock", { questionId: "q1", part: "b", message: MESSAGE })).toEqual({ ok: true, duplicate: false });
    expect(db.resQuestion.findFirst.mock.calls[0][0].where).toEqual({ id: "q1", productId: "p1", status: "published" });
    expect(db.resReport.create).toHaveBeenCalledWith({ data: { questionId: "q1", userId: "u_1", part: "b", message: MESSAGE } });
  });

  it("drops a part label the question does not have", async () => {
    await reportMistakeAction("ib-aa-sl-mock", { questionId: "q1", part: "z", message: MESSAGE });
    expect(db.resReport.create.mock.calls[0][0].data.part).toBeNull();
  });

  it("refuses a message too short or too long, before reading anything", async () => {
    expect(await reportMistakeAction("ib-aa-sl-mock", { questionId: "q1", message: "wrong" })).toMatchObject({ ok: false });
    expect(await reportMistakeAction("ib-aa-sl-mock", { questionId: "q1", message: "x".repeat(1001) })).toMatchObject({ ok: false });
    expect(db.resReport.create).not.toHaveBeenCalled();
    expect(user).not.toHaveBeenCalled();
  });

  it("needs access to the resource", async () => {
    access.mockResolvedValue(null);
    expect(await reportMistakeAction("ib-aa-sl-mock", { questionId: "q1", message: MESSAGE })).toMatchObject({ ok: false, locked: true });
    user.mockResolvedValue(null);
    expect(await reportMistakeAction("ib-aa-sl-mock", { questionId: "q1", message: MESSAGE })).toMatchObject({ ok: false });
    expect(db.resReport.create).not.toHaveBeenCalled();
  });

  it("refuses a question outside the resource or not published", async () => {
    db.resQuestion.findFirst.mockResolvedValue(null);
    expect(await reportMistakeAction("ib-aa-sl-mock", { questionId: "q_other", message: MESSAGE })).toMatchObject({ ok: false });
    expect(db.resReport.create).not.toHaveBeenCalled();
  });

  it("thanks a repeat without storing it twice", async () => {
    db.resReport.findFirst.mockResolvedValue({ id: "r0" });
    expect(await reportMistakeAction("ib-aa-sl-mock", { questionId: "q1", message: MESSAGE })).toEqual({ ok: true, duplicate: true });
    expect(db.resReport.create).not.toHaveBeenCalled();
  });

  it("stops at ten reports a day", async () => {
    db.resReport.count.mockResolvedValue(10);
    expect(await reportMistakeAction("ib-aa-sl-mock", { questionId: "q1", message: MESSAGE })).toMatchObject({ ok: false });
    expect(db.resReport.create).not.toHaveBeenCalled();
  });
});
