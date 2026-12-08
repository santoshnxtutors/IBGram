import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * `mutate()` and the transaction it promises (adminplan Phase 1A,
 * `audit.test.ts`): exactly one audit row per change, a failed audit write
 * takes the change down with it, the diff names only what moved, and an
 * irreversible change without a reason never starts.
 *
 * The transaction stub stages writes and commits them only when the callback
 * resolves, which is what Postgres does, so "rolled back" is observable.
 */

const h = vi.hoisted(() => ({
  committed: [] as Array<{ table: string; data: Record<string, unknown> }>,
  auditFails: false,
  ran: 0,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
      const staged: Array<{ table: string; data: Record<string, unknown> }> = [];
      const tx = {
        contactLead: {
          update: async ({ data }: { data: Record<string, unknown> }) => {
            h.ran += 1;
            staged.push({ table: "contactLead", data });
            return { id: "lead-1", ...data };
          },
        },
        auditLog: {
          create: async ({ data }: { data: Record<string, unknown> }) => {
            if (h.auditFails) throw new Error("audit insert failed");
            staged.push({ table: "auditLog", data });
            return data;
          },
        },
      };
      const result = await fn(tx);
      h.committed.push(...staged);
      return result;
    },
  },
}));
vi.mock("../access", () => ({ getStaffContext: vi.fn(async () => null) }));

const { AuditRequiredError, mutate, mutateAs } = await import("../audit");

const CTX = {
  staffId: "staff-1",
  userId: "user-1",
  username: "asha",
  email: "asha@ibgram.com",
  level: "lead" as const,
  capabilities: new Set<never>(),
  scopes: [],
  impersonating: null,
  ip: "203.0.113.9",
  userAgent: "vitest",
  requestId: "req-42",
};

const closeLead = (reason?: string, destructive?: boolean) =>
  mutateAs(CTX, {
    action: "lead.status",
    entityType: "ContactLead",
    entityId: "lead-1",
    reason,
    destructive,
    before: { status: "new", name: "Priya" },
    after: { status: "closed", name: "Priya" },
    run: (tx) => tx.contactLead.update({ where: { id: "lead-1" }, data: { status: "closed" } }),
  });

beforeEach(() => {
  h.committed.length = 0;
  h.auditFails = false;
  h.ran = 0;
});

describe("mutateAs", () => {
  it("commits the change and exactly one audit row, stamped with the request id", async () => {
    await closeLead("Duplicate of lead-0, ticket 12.");
    expect(h.committed.map((row) => row.table)).toEqual(["contactLead", "auditLog"]);
    expect(h.committed[1]!.data).toMatchObject({ action: "lead.status", actorId: "user-1", requestId: "req-42" });
  });

  it("rolls the change back when the audit row cannot be written", async () => {
    h.auditFails = true;
    await expect(closeLead("Duplicate of lead-0, ticket 12.")).rejects.toThrow("audit insert failed");
    expect(h.ran).toBe(1);
    expect(h.committed).toEqual([]);
  });

  it("records only the fields that moved", async () => {
    await closeLead("Duplicate of lead-0, ticket 12.");
    expect(h.committed[1]!.data).toMatchObject({ beforeJson: { status: "new" }, afterJson: { status: "closed" } });
  });

  it("refuses a destructive change without a real reason, before anything runs", async () => {
    await expect(closeLead(undefined, true)).rejects.toBeInstanceOf(AuditRequiredError);
    await expect(closeLead("dupe", true)).rejects.toBeInstanceOf(AuditRequiredError);
    expect(h.ran).toBe(0);
    expect(h.committed).toEqual([]);
  });

  it("runs a destructive change that says why", async () => {
    await closeLead("Spam submission from a bot, ticket 31.", true);
    expect(h.committed).toHaveLength(2);
  });
});

describe("mutate", () => {
  it("refuses to run anything it cannot attribute", async () => {
    await expect(
      mutate({ action: "lead.status", entityType: "ContactLead", run: async () => ({}) }),
    ).rejects.toBeInstanceOf(AuditRequiredError);
    expect(h.committed).toEqual([]);
  });
});
