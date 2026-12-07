import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The inline-edit registry is the security boundary.
 *
 * The client sends a registry key, a row id and a value — nothing else. So the
 * properties worth asserting are the ones that are invisible from the UI:
 *
 *   1. A key the registry does not hold reaches no delegate at all. Not "errors
 *      later": a `prisma[model][column]` driven by browser input is how one
 *      editable status cell becomes a write to any column of any table.
 *   2. An enum value is checked against the registry's list, not the Prisma
 *      enum, so a value the console does not offer cannot be set.
 *   3. "__proto__" is a key like any other on a plain object, and a plain
 *      `[key]` read returns Object.prototype — which is truthy.
 *   4. The change goes through `mutate()`, so the audit row is written in the
 *      same transaction and carries the before and after of the one column.
 */

const calls: string[] = [];
const reads: Array<{ model: string; args: Record<string, unknown> }> = [];
const updates: Array<{ model: string; args: Record<string, unknown> }> = [];
const auditRows: Array<Record<string, unknown>> = [];
let row: Record<string, unknown> | null = null;

/**
 * The real access gate runs in these specs, as in `reveal.test.ts`: spying on
 * the exported `getStaffContext` never reaches the module-local binding
 * `requireCapability` calls, so the gate's dependencies are mocked instead and
 * the gate itself is exercised rather than replaced by a stub.
 */
vi.mock("../admin-auth", () => ({
  getAdminSession: vi.fn(async () => ({
    username: "asha",
    email: "asha@ibgram.com",
    role: "owner",
    permissions: [],
    issuedAt: 1,
    expiresAt: 9_999_999_999_999,
  })),
}));

vi.mock("@/lib/db", () => {
  const delegate = (name: string) => ({
    findFirst: vi.fn(async (args: Record<string, unknown>) => {
      calls.push(`read:${name}`);
      reads.push({ model: name, args });
      return row;
    }),
    update: vi.fn(async (args: Record<string, unknown>) => {
      calls.push(`write:${name}`);
      updates.push({ model: name, args });
      return { ...(args.data as Record<string, unknown>) };
    }),
  });

  const tx = {
    contactLead: delegate("contactLead"),
    tutor: delegate("tutor"),
    auditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        calls.push("audit");
        auditRows.push(data);
        return data;
      }),
    },
  };

  return {
    prisma: {
      ...tx,
      // Consumed by getStaffContext, not by the edit itself.
      user: {
        findFirst: vi.fn(async () => ({
          id: "user-1",
          username: "asha",
          email: "asha@ibgram.com",
          staffMember: {
            id: "staff-1",
            level: "owner",
            status: "active",
            grants: [],
            scopes: [],
          },
        })),
      },
      $transaction: vi.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx)),
    },
    default: {},
  };
});

vi.mock("next/headers", () => ({
  headers: async () => ({ get: () => null }),
  cookies: async () => ({ get: () => undefined, set: () => undefined }),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const { editInline, inlineField, InlineEditRefusedError } = await import("../inline-edit");

beforeEach(() => {
  calls.length = 0;
  reads.length = 0;
  updates.length = 0;
  auditRows.length = 0;
  row = { status: "new", adminNotes: "earlier note" };
});

describe("the inline-edit registry", () => {
  it("refuses a key it does not hold, and touches no delegate", async () => {
    await expect(
      editInline({ key: "tutor.hourlyRate", id: "t-1", value: "9999" }),
    ).rejects.toBeInstanceOf(InlineEditRefusedError);
    expect(calls).toEqual([]);
  });

  it('refuses "__proto__" and the other inherited keys', async () => {
    for (const key of ["__proto__", "constructor", "toString", ""]) {
      await expect(
        editInline({ key, id: "lead-1", value: "closed" }),
        `key "${key}" must be refused`,
      ).rejects.toBeInstanceOf(InlineEditRefusedError);
    }
    expect(calls).toEqual([]);
    // Same hazard in the non-throwing lookup the surfaces use.
    expect(inlineField("__proto__")).toBeNull();
    expect(inlineField("lead.status")?.field).toBe("status");
  });
});

describe("an enum field", () => {
  it("refuses a value outside the registry's options", async () => {
    await expect(
      editInline({ key: "lead.status", id: "lead-1", value: "archived" }),
    ).rejects.toBeInstanceOf(InlineEditRefusedError);
    // "archived" is a real status elsewhere in the console but not a lead
    // status, so nothing may be read or written for it.
    expect(calls).toEqual([]);
  });

  it("writes the change through mutate, with the before and after of that column", async () => {
    // No reason given: a lead status move is not reason-gated.
    const stored = await editInline({ key: "lead.status", id: "lead-1", value: "contacted" });

    expect(stored).toBe("contacted");
    // The pre-image is read inside the transaction, then the write, then the
    // audit row — all three or none.
    expect(calls).toEqual(["read:contactLead", "write:contactLead", "audit"]);
    expect(updates[0]).toMatchObject({ model: "contactLead", args: { where: { id: "lead-1" } } });
    expect((updates[0]!.args.data as Record<string, unknown>).status).toBe("contacted");

    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]).toMatchObject({
      action: "inline.lead.status",
      entityType: "ContactLead",
      entityId: "lead-1",
      beforeJson: { status: "new" },
      afterJson: { status: "contacted" },
    });
  });

  it("reads a tutor through the surface's scope, so a deleted row is gone not editable", async () => {
    await editInline({ key: "tutor.status", id: "t-1", value: "paused" });
    expect(reads[0]).toMatchObject({ model: "tutor", args: { where: { id: "t-1", deletedAt: null } } });
  });

  it("refuses a record the scoped read cannot find", async () => {
    row = null;
    await expect(
      editInline({ key: "tutor.status", id: "gone", value: "paused" }),
    ).rejects.toBeInstanceOf(InlineEditRefusedError);
    expect(calls).toEqual(["read:tutor"]);
    expect(auditRows).toEqual([]);
  });
});

describe("a text field", () => {
  it("trims what it stores", async () => {
    const stored = await editInline({
      key: "lead.notes",
      id: "lead-1",
      value: "   rang back, left voicemail   ",
    });

    expect(stored).toBe("rang back, left voicemail");
    expect((updates[0]!.args.data as Record<string, unknown>).adminNotes).toBe(
      "rang back, left voicemail",
    );
  });

  it("refuses text longer than the registry's cap, before any write", async () => {
    const cap = inlineField("lead.notes")!.maxLength!;
    await expect(
      editInline({ key: "lead.notes", id: "lead-1", value: "x".repeat(cap + 1) }),
    ).rejects.toBeInstanceOf(InlineEditRefusedError);
    expect(calls).toEqual([]);
  });

  it("allows an empty box, because clearing a note is an edit", async () => {
    const stored = await editInline({ key: "lead.notes", id: "lead-1", value: "   " });
    expect(stored).toBe("");
    expect((updates[0]!.args.data as Record<string, unknown>).adminNotes).toBe("");
  });
});
