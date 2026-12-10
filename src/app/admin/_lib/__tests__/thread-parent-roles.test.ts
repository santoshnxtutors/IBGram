import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Who the console treats as a parent: the seat on a support thread staff
 * open, and the "Parents" audience of a broadcast.
 *
 * `FamilyMember.role` is free text and an import writes "Parent". Matched
 * exactly, that parent was seated as a student, and was left out of every
 * broadcast to parents. The user mock filters as Prisma does: `in` is an exact
 * match, and a filter it does not read is refused.
 */

type Person = {
  id: string;
  accountType: string | null;
  status: string;
  deletedAt: Date | null;
  memberships: Array<{ role: string; leftAt: Date | null }>;
};
type UserWhere = Record<string, unknown>;

const h = vi.hoisted(() => ({
  ctx: { staffId: "st-1", userId: "u-staff", username: "priya", level: "lead" },
  people: [] as Person[],
  /** Every `create` and `createMany` the transaction ran, by model. */
  writes: [] as Array<{ path: string; data: unknown }>,
  groupBys: 0,
}));

const db = vi.hoisted(() => {
  const matches = (p: Person, where: UserWhere): boolean =>
    Object.entries(where).every(([key, cond]) => {
      if (key === "id") return p.id === cond;
      if (key === "deletedAt" && cond === null) return p.deletedAt === null;
      if (key === "status") return p.status === cond;
      if (key === "accountType") {
        const want = cond as string | { in: string[] };
        return typeof want === "string" ? p.accountType === want : want.in.includes(p.accountType ?? "");
      }
      if (key === "familyMemberships") {
        const some = (cond as { some: { role: { in: string[] }; leftAt: null } }).some;
        return p.memberships.some((m) => some.role.in.includes(m.role) && m.leftAt === null);
      }
      if (key === "OR") return (cond as UserWhere[]).some((branch) => matches(p, branch));
      throw new Error(`unread filter ${key}`);
    });
  // Both actions select the current memberships' roles.
  const shape = (p: Person) => ({
    id: p.id,
    email: `${p.id}@example.com`,
    accountType: p.accountType,
    familyMemberships: p.memberships.filter((m) => m.leftAt === null).map((m) => ({ role: m.role })),
  });
  const write = (path: string, result: unknown) => async ({ data }: { data: unknown }) => {
    h.writes.push({ path, data });
    return result;
  };

  const client: Record<string, unknown> = {
    user: {
      findFirst: async ({ where }: { where: UserWhere }) => {
        const found = h.people.find((p) => matches(p, where));
        return found ? shape(found) : null;
      },
      findMany: async ({ where }: { where: UserWhere }) => h.people.filter((p) => matches(p, where)).map(shape),
    },
    familyMember: {
      groupBy: async () => {
        h.groupBys += 1;
        const roles = h.people.flatMap((p) => p.memberships.map((m) => m.role));
        return [...new Set(roles)].map((role) => ({ role }));
      },
    },
    thread: { findFirst: async () => null, create: write("thread.create", { id: "t-1" }) },
    threadParticipant: { createMany: write("threadParticipant.createMany", { count: 1 }) },
    message: { create: write("message.create", { id: "m-1" }) },
  };
  return client;
});

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("../access", () => ({
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
  getStaffContext: async () => h.ctx,
  requireCapability: async () => h.ctx,
  requireConfirmed: async () => h.ctx,
}));
vi.mock("../audit", () => ({
  AuditRequiredError: class extends Error {},
  mutateAs: async (_ctx: unknown, spec: { run: (tx: unknown) => Promise<unknown> }) => spec.run(db),
  recordAccess: async () => {},
}));
vi.mock("../scope", () => ({ scopeWhere: () => null, withScope: (where: unknown) => where }));
vi.mock("@/lib/admin/schema-ready", () => ({ tableReady: async () => true }));
vi.mock("@/lib/notifications/event", () => ({
  DISPATCH_RECIPIENT_CAP: 200,
  dispatchEvent: async () => ({
    rules: 0,
    recipients: 0,
    inapp: 0,
    emails: 0,
    digest: 0,
    dryRun: 0,
    capped: 0,
    cohort: null,
    error: null,
  }),
}));

const { openSupportThreadAction, sendBroadcastAction } = await import("../thread-actions");

const LEFT = new Date("2026-03-01T00:00:00Z");

function person(id: string, roles: Array<string | [string, Date]>, accountType: string | null = null): Person {
  return {
    id,
    accountType,
    status: "active",
    deletedAt: null,
    memberships: roles.map((role) => (Array.isArray(role) ? { role: role[0], leftAt: role[1] } : { role, leftAt: null })),
  };
}

beforeEach(() => {
  h.people = [];
  h.writes = [];
  h.groupBys = 0;
});

describe("opening a support thread with a parent", () => {
  function seatOf(userId: string): string | undefined {
    const created = h.writes.find((w) => w.path === "thread.create")?.data as {
      participants: { create: Array<{ userId: string; role: string }> };
    };
    return created?.participants.create.find((p) => p.userId === userId)?.role;
  }
  function open(userId: string) {
    const form = new FormData();
    form.set("userId", userId);
    form.set("subject", "About next week");
    return openSupportThreadAction(form);
  }

  it.each(["parent", "Parent", " parent", "GUARDIAN"])("seats a parent stored as %j as a parent", async (role) => {
    h.people = [person("u-par", [role])];

    const result = await open("u-par");

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    expect(seatOf("u-par")).toBe("parent");
  });

  it("seats a grandparent, or a parent who has left, as a student", async () => {
    h.people = [person("u-gran", ["grandparent"]), person("u-gone", [["Parent", LEFT]])];

    await open("u-gran");
    expect(seatOf("u-gran")).toBe("student");

    h.writes = [];
    await open("u-gone");
    expect(seatOf("u-gone")).toBe("student");
  });
});

describe("a broadcast to parents", () => {
  function send(type: "parent" | "all") {
    return sendBroadcastAction({
      subject: "Term dates",
      body: "The spring term starts on 6 January, and classes run as usual.",
      reason: "Term dates announcement",
      audience: { type, city: "", status: "active" },
      previewedCount: 0,
    });
  }
  function recipients(): Array<{ userId: string; role: string }> {
    const write = h.writes.find((w) => w.path === "threadParticipant.createMany");
    return (write?.data ?? []) as Array<{ userId: string; role: string }>;
  }

  beforeEach(() => {
    h.people = [
      person("u-par-a", ["parent"]),
      person("u-par-b", ["Parent"]),
      person("u-par-c", [" parent", "GUARDIAN"]),
      person("u-gone", [["Parent", LEFT]]),
      person("u-gran", ["grandparent"]),
      person("u-stu", ["student"], "student"),
    ];
  });

  it("reaches a parent whose role is stored as \"Parent\", \" parent\" or \"GUARDIAN\"", async () => {
    const result = await send("parent");

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    expect(recipients()).toEqual([
      expect.objectContaining({ userId: "u-par-a", role: "parent" }),
      expect.objectContaining({ userId: "u-par-b", role: "parent" }),
      expect.objectContaining({ userId: "u-par-c", role: "parent" }),
    ]);
    // The send reads the stored spellings itself, as the preview does.
    expect(h.groupBys).toBe(1);
  });

  it("includes them in \"all\" as well", async () => {
    await send("all");

    expect(recipients().map((r) => r.userId)).toEqual(["u-par-a", "u-par-b", "u-par-c", "u-stu"]);
  });
});
