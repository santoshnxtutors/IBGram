import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The daily reveal cap under parallel requests.
 *
 * `recordReveal` counted today's reveals and then inserted, as two separate
 * statements. A staff member one short of the cap who fired reveals in
 * parallel had every one of them read "49 used", so all of them went through.
 * The fix runs both under a per-person advisory lock; the mock below models
 * that lock (`pg_advisory_xact_lock` waits for the holder's transaction to end).
 */

const rows: unknown[] = [];
const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

const revealLog = {
  count: vi.fn(async () => {
    await tick();
    return rows.length;
  }),
  create: vi.fn(async ({ data }: { data: unknown }) => {
    await tick();
    rows.push(data);
    return data;
  }),
};

let lockTail: Promise<void> = Promise.resolve();
const lockStatements: string[] = [];

vi.mock("../access", () => ({ getStaffContext: async () => ({ staffId: "staff-1", ip: null }) }));
vi.mock("@/lib/db", () => ({
  prisma: {
    revealLog,
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => {
      let release = () => {};
      const tx = {
        revealLog,
        $executeRaw: async (strings: TemplateStringsArray) => {
          lockStatements.push(strings.join("?"));
          const previous = lockTail;
          lockTail = new Promise<void>((resolve) => {
            release = resolve;
          });
          await previous;
        },
      };
      try {
        return await work(tx);
      } finally {
        release();
      }
    },
  },
}));

const { REVEAL_DAILY_CAP, RevealCapError, recordReveal } = await import("../audit");

const reveal = () =>
  recordReveal({ subjectType: "lead", subjectId: "lead-1", field: "phone", reason: "Parent asked for a call back." });

beforeEach(() => {
  rows.length = 0;
  lockStatements.length = 0;
});

describe("recordReveal at the edge of the daily cap", () => {
  it("lets exactly one of two parallel reveals through when one is left", async () => {
    rows.push(...Array.from({ length: REVEAL_DAILY_CAP - 1 }, (_, i) => ({ id: i })));

    const results = await Promise.allSettled([reveal(), reveal()]);

    expect(rows).toHaveLength(REVEAL_DAILY_CAP);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(RevealCapError);
    expect(lockStatements[0]).toContain("pg_advisory_xact_lock");
  });
});
