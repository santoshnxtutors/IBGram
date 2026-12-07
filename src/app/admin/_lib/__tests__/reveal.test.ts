import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The reveal allow-list and its ordering.
 *
 * Two properties matter here and neither is visible from the UI:
 *
 *   1. **Only listed (subject, field) pairs are readable.** The parameters come
 *      from the browser, so a dynamic `prisma[table][column]` lookup would turn
 *      a reveal button into an arbitrary read of the database. The refusal has
 *      to happen before any delegate is touched.
 *   2. **The log is written before the value is read.** A reveal logged but not
 *      shown is acceptable; a value shown but not logged is the failure this
 *      whole mechanism exists to prevent.
 */

const calls: string[] = [];
const revealRows: Array<Record<string, unknown>> = [];
let revealCount = 0;

/**
 * The real access gate runs in these specs.
 *
 * `vi.spyOn(accessModule, "getStaffContext")` does not work here: inside
 * `access.ts`, `requireCapability` calls its own module-local binding, which a
 * spy on the export object never touches — every reveal fell through to
 * `notFound()`. So the gate's *dependencies* are mocked instead (the session
 * and the user row), which exercises `requireConfirmed` and
 * `requireCapability` for real rather than replacing them with a stub that
 * would only assert the stub.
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
    findUnique: vi.fn(async () => {
      calls.push(`read:${name}`);
      return { phone: "+91 98765 43210", email: "parent@example.com" };
    }),
  });
  const prisma = {
    // Consumed by getStaffContext, not by the reveal itself.
    user: {
      ...delegate("user"),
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
    tutor: delegate("tutor"),
    studentProfile: delegate("studentProfile"),
    contactLead: delegate("contactLead"),
    revealLog: {
      count: vi.fn(async () => revealCount),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        calls.push("log:revealLog.create");
        revealRows.push(data);
        return data;
      }),
    },
    // recordReveal counts and logs under a per-person advisory lock.
    $executeRaw: vi.fn(async () => 0),
    $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>): Promise<unknown> => run(prisma)),
  };
  return { prisma, default: {} };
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

const { REVEAL_DAILY_CAP } = await import("../audit");
const { revealFieldAction, revealableFields } = await import("../reveal-actions");

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

const GOOD_REASON = "Parent asked us to call them back about the demo.";

beforeEach(() => {
  calls.length = 0;
  revealRows.length = 0;
  revealCount = 0;
});

describe("the reveal allow-list", () => {
  it("refuses a subject type it does not know, without reading anything", async () => {
    const result = await revealFieldAction(
      form({ subjectType: "payment", subjectId: "x", field: "phone", reason: GOOD_REASON }),
    );
    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("refuses a field that is not revealable on that subject", async () => {
    // `user` holds no phone column at all; asking for one must be refused by
    // the list rather than reaching Prisma and erroring there.
    const result = await revealFieldAction(
      form({ subjectType: "user", subjectId: "u1", field: "phone", reason: GOOD_REASON }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/not a revealable field/i);
    expect(calls).toEqual([]);
  });

  it("refuses an attempt to name an arbitrary column", async () => {
    for (const field of ["passwordHash", "id", "__proto__", "constructor", ""]) {
      const result = await revealFieldAction(
        form({ subjectType: "tutor", subjectId: "t1", field, reason: GOOD_REASON }),
      );
      expect(result.ok, `field "${field}" must be refused`).toBe(false);
    }
    expect(calls).toEqual([]);
  });

  it("refuses when no record is named", async () => {
    const result = await revealFieldAction(
      form({ subjectType: "tutor", subjectId: "", field: "phone", reason: GOOD_REASON }),
    );
    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("reports what each subject allows", async () => {
    expect(await revealableFields("tutor")).toEqual(["phone", "email"]);
    expect(await revealableFields("user")).toEqual(["email"]);
    expect(await revealableFields("lead")).toEqual(["phone", "email"]);
    expect(await revealableFields("student")).toEqual(["phone"]);
    // Table names are not subject keys: "contactLead" is the table, "lead" the subject.
    expect(await revealableFields("contactLead")).toEqual([]);
    expect(await revealableFields("studentProfile")).toEqual([]);
    expect(await revealableFields("nonsense")).toEqual([]);
  });
});

describe("the reason gate", () => {
  it("refuses a reveal with no reason, before reading or logging", async () => {
    const result = await revealFieldAction(
      form({ subjectType: "tutor", subjectId: "t1", field: "phone", reason: "" }),
    );
    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("refuses a reason too short to explain anything", async () => {
    const result = await revealFieldAction(
      form({ subjectType: "tutor", subjectId: "t1", field: "phone", reason: "needed" }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/at least 8 characters/i);
    expect(calls).toEqual([]);
  });
});

describe("a permitted reveal", () => {
  it("logs BEFORE it reads, so a value cannot be shown unlogged", async () => {
    const result = await revealFieldAction(
      form({ subjectType: "tutor", subjectId: "t1", field: "phone", reason: GOOD_REASON }),
    );

    expect(result.ok).toBe(true);
    // The ordering is the assertion.
    expect(calls).toEqual(["log:revealLog.create", "read:tutor"]);
  });

  it("records the reason, subject and field verbatim", async () => {
    await revealFieldAction(
      form({ subjectType: "lead", subjectId: "lead-9", field: "email", reason: GOOD_REASON }),
    );

    expect(revealRows).toHaveLength(1);
    expect(revealRows[0]).toMatchObject({
      staffId: "staff-1",
      subjectType: "lead",
      subjectId: "lead-9",
      field: "email",
      reason: GOOD_REASON,
    });
  });

  it("returns the value and the reveals left today", async () => {
    const result = await revealFieldAction(
      form({ subjectType: "tutor", subjectId: "t1", field: "email", reason: GOOD_REASON }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toBe("parent@example.com");
      expect(result.remaining).toBeLessThanOrEqual(REVEAL_DAILY_CAP);
    }
  });
});

describe("the daily cap", () => {
  it("blocks the reveal past the cap, and reads nothing", async () => {
    revealCount = REVEAL_DAILY_CAP;

    const result = await revealFieldAction(
      form({ subjectType: "tutor", subjectId: "t1", field: "phone", reason: GOOD_REASON }),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/cap|reveal/i);
    // Refused at the cap: nothing logged, and crucially nothing read.
    expect(calls).toEqual([]);
  });

  it("still allows the last reveal below the cap", async () => {
    revealCount = REVEAL_DAILY_CAP - 1;

    const result = await revealFieldAction(
      form({ subjectType: "tutor", subjectId: "t1", field: "phone", reason: GOOD_REASON }),
    );
    expect(result.ok).toBe(true);
  });
});
