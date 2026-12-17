import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";

import { importResources } from "../importer";

/**
 * An import writes new questions as drafts, so nothing reaches a student
 * before review; re-importing a question that is already live corrects its
 * content and leaves it live.
 */

const product = {
  slug: "test-practice",
  kind: "practice",
  programme: "IB DP",
  title: "Test practice",
  summary: "A short test.",
  description: "Long description.",
  details: {},
  priceInr: 299,
  priceUsd: 5,
  status: "draft",
  position: 1,
};
const question = (code: string) => ({
  code,
  mode: "paper",
  stem: "Solve $x^2 - 5x + 6 = 0$.",
  difficulty: 2,
  calculator: false,
  parts: [{ label: "a", text: "Find $x$.", marks: 2, kind: "num", answer: [2, 3], check: { zeros: "x^2-5x+6" }, scheme: ["M1 Factorises", "A1 Both roots"], solution: "$(x-2)(x-3)=0$" }],
});

function fakeDb() {
  const upsert = vi.fn().mockResolvedValue({});
  const tx = {
    resProduct: { findUnique: vi.fn().mockResolvedValue({ id: "p1" }), upsert: vi.fn().mockResolvedValue({ id: "p1", slug: "test-practice" }) },
    resQuestion: {
      findMany: vi.fn().mockResolvedValue([{ id: "q_old", code: "TST-01", _count: { marks: 3 } }]),
      upsert,
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const db = {
    resQuestion: { findMany: vi.fn().mockResolvedValue([]) },
    $transaction: vi.fn(async (run: (t: typeof tx) => unknown) => run(tx)),
  };
  return { db: db as unknown as PrismaClient, upsert };
}

describe("importResources", () => {
  it("creates new questions as drafts and never touches an existing question's status", async () => {
    const { db, upsert } = fakeDb();
    const outcome = await importResources(db, { format: "ibgram-resources/1", product, questions: [question("TST-01"), question("TST-02")] }, { write: true });

    expect(outcome.errors).toEqual([]);
    expect(outcome).toMatchObject({ created: 1, updated: 1 });
    for (const [args] of upsert.mock.calls) {
      expect(args.create.status).toBe("draft");
      expect(args.update).not.toHaveProperty("status");
    }
  });

  it("writes nothing on a dry run", async () => {
    const { db, upsert } = fakeDb();
    const outcome = await importResources(db, { format: "ibgram-resources/1", product, questions: [question("TST-02")] }, { write: false });
    expect(outcome.written).toBe(false);
    expect(upsert).not.toHaveBeenCalled();
  });
});
