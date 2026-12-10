import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The step-up gate and the audit row it produces.
 *
 * OTP/authenticator was cut from scope, so a typed reason plus an explicit
 * confirm IS the step-up for money and access actions. That makes these
 * assertions the load-bearing ones: if a reason can be omitted, or if it fails
 * to reach the audit row verbatim, then privileged actions stop being
 * explainable after the fact and the whole spine is decorative.
 */

/** Captures what mutateAs tried to write, without a database. */
const auditRows: Array<Record<string, unknown>> = [];

vi.mock("@/lib/db", () => {
  const tx = {
    auditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        auditRows.push(data);
        return data;
      }),
    },
    blogPost: { update: vi.fn(async () => ({ id: "post-1", status: "published" })) },
  };
  return {
    prisma: {
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
      user: { findFirst: vi.fn(async () => null), findUnique: vi.fn(async () => null) },
      staffMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
    },
    default: {},
  };
});

const headerStore = new Map<string, string>();
vi.mock("next/headers", () => ({
  headers: async () => ({ get: (key: string) => headerStore.get(key) ?? null }),
  cookies: async () => ({ get: () => undefined, set: () => undefined }),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

/**
 * The gate resolves the caller before it reads the reason (so a caller without
 * the capability gets the 404, not a "write a reason" that confirms the action
 * exists). A spy on getStaffContext does not reach that internal call, so the
 * session and the staff row behind it are what these specs set.
 */
const signedIn = vi.hoisted(() => ({ level: null as "owner" | "viewer" | null }));
vi.mock("../admin-auth", () => ({
  getAdminSession: vi.fn(async () =>
    signedIn.level
      ? { username: "asha", role: signedIn.level, permissions: [], issuedAt: 1, expiresAt: 9_999_999_999_999 }
      : null,
  ),
  adminSessionIsIdle: vi.fn(async () => false),
}));

const { prisma } = await import("@/lib/db");
function signInAs(level: "owner" | "viewer") {
  signedIn.level = level;
  vi.mocked(prisma.user.findFirst).mockResolvedValue({
    id: "user-1",
    username: "asha",
    email: "asha@ibgram.com",
    staffMember: { id: "staff-1", level, status: "active", grants: [], scopes: [] },
  } as never);
}

const { AccessDeniedError, requireConfirmed, refusePublishWithoutRights, isMissingTableError } =
  await import("../access");
const { mutateAs, diffOf } = await import("../audit");
const { effectiveCapabilities } = await import("../capabilities");
type StaffContext = Awaited<ReturnType<typeof import("../access").getStaffContext>>;

function contextFor(level: "owner" | "manager", overrides: Partial<NonNullable<StaffContext>> = {}) {
  return {
    staffId: "staff-1",
    userId: "user-1",
    username: "asha",
    email: "asha@ibgram.com",
    level,
    capabilities: effectiveCapabilities(level),
    scopes: [],
    impersonating: null,
    ip: "203.0.113.9",
    userAgent: "vitest",
    ...overrides,
  } as NonNullable<StaffContext>;
}

beforeEach(() => {
  auditRows.length = 0;
  signedIn.level = null;
  vi.mocked(prisma.user.findFirst).mockResolvedValue(null);
});

describe("requireConfirmed", () => {
  it("refuses a privileged action with no reason", async () => {
    signInAs("owner");
    await expect(requireConfirmed("access.manage", "")).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("refuses a reason too short to mean anything", async () => {
    signInAs("owner");
    // "fixing" is 6 characters: the kind of placeholder that defeats the point.
    await expect(requireConfirmed("access.manage", "fixing")).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(requireConfirmed("access.manage", "       ")).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("answers 404 to a caller without the capability before it asks for a reason", async () => {
    // A viewer who leaves the reason out learns nothing: the same not-found a
    // missing route gives, not a prompt that says the action is real.
    signInAs("viewer");
    await expect(requireConfirmed("access.manage", "")).rejects.toThrow("NEXT_NOT_FOUND");
    signedIn.level = null;
    await expect(requireConfirmed("access.manage", "")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("returns the caller once the capability and a real reason are both there", async () => {
    signInAs("owner");
    const ctx = await requireConfirmed("access.manage", "Granting Priya the payouts desk, ticket 88.");
    expect(ctx.staffId).toBe("staff-1");
  });
});

describe("the reason reaches the audit row", () => {
  it("is written verbatim, not summarised or trimmed away", async () => {
    const reason = "Parent asked us to close the account on 9 Nov — ticket 412.";
    await mutateAs(contextFor("owner"), {
      action: "blog.update",
      entityType: "BlogPost",
      entityId: "post-1",
      reason,
      run: (tx) => tx.blogPost.update({ where: { id: "post-1" }, data: {} }),
    });

    expect(auditRows).toHaveLength(1);
    const metadata = auditRows[0]!.metadata as Record<string, unknown>;
    expect(metadata.reason).toBe(reason);
    expect(auditRows[0]!.action).toBe("blog.update");
    expect(auditRows[0]!.actorId).toBe("user-1");
    expect(metadata.actorUsername).toBe("asha");
  });

  it("records the impersonated user, so a view-as change is not filed as a direct one", async () => {
    await mutateAs(
      contextFor("owner", { impersonating: { userId: "student-77", label: "ravi" } }),
      {
        action: "blog.update",
        entityType: "BlogPost",
        reason: "Reproducing the bug the student reported.",
        run: (tx) => tx.blogPost.update({ where: { id: "post-1" }, data: {} }),
      },
    );

    const metadata = auditRows[0]!.metadata as Record<string, unknown>;
    // The real actor stays the actor; the impersonation is recorded alongside.
    expect(auditRows[0]!.actorId).toBe("user-1");
    expect(metadata.impersonatedUserId).toBe("student-77");
  });

  it("writes one row per action, so a single confirmation cannot cover two changes", async () => {
    const ctx = contextFor("owner");
    await mutateAs(ctx, {
      action: "blog.update",
      entityType: "BlogPost",
      reason: "First change, ticket 412.",
      run: (tx) => tx.blogPost.update({ where: { id: "post-1" }, data: {} }),
    });
    await mutateAs(ctx, {
      action: "blog.delete",
      entityType: "BlogPost",
      reason: "Second change, ticket 413.",
      run: (tx) => tx.blogPost.update({ where: { id: "post-1" }, data: {} }),
    });

    expect(auditRows).toHaveLength(2);
    expect((auditRows[0]!.metadata as Record<string, unknown>).reason).toBe("First change, ticket 412.");
    expect((auditRows[1]!.metadata as Record<string, unknown>).reason).toBe("Second change, ticket 413.");
  });

  it("records a null reason rather than an empty string when none was given", async () => {
    await mutateAs(contextFor("owner"), {
      action: "blog.update",
      entityType: "BlogPost",
      reason: "   ",
      run: (tx) => tx.blogPost.update({ where: { id: "post-1" }, data: {} }),
    });
    expect((auditRows[0]!.metadata as Record<string, unknown>).reason).toBeNull();
  });
});

describe("refusePublishWithoutRights", () => {
  it("lets an edit through untouched", () => {
    expect(refusePublishWithoutRights(contextFor("manager"), "draft")).toBeNull();
    expect(refusePublishWithoutRights(contextFor("manager"), undefined)).toBeNull();
    expect(refusePublishWithoutRights(contextFor("manager"), null)).toBeNull();
  });

  it("refuses a manager publishing, since the level baseline withholds content.publish", () => {
    const ctx = contextFor("manager");
    expect(ctx.capabilities.has("content.edit")).toBe(true);
    expect(ctx.capabilities.has("content.publish")).toBe(false);

    const refused = refusePublishWithoutRights(ctx, "published");
    expect(refused).toBeInstanceOf(Response);
    expect(refused!.status).toBe(403);
  });

  it("allows an owner to publish", () => {
    expect(refusePublishWithoutRights(contextFor("owner"), "published")).toBeNull();
  });
});

describe("isMissingTableError", () => {
  /**
   * This predicate decides whether a database error may downgrade the access
   * model to the legacy session role. A false positive turns a transient
   * outage into a silent change of who can do what, so it has to say yes to
   * exactly one situation: the table is not there yet.
   */
  it("recognises the pre-migration error by code", () => {
    expect(isMissingTableError({ code: "P2021" })).toBe(true);
    expect(isMissingTableError({ code: "42P01" })).toBe(true);
  });

  it("recognises it through Prisma's wrapping", () => {
    expect(isMissingTableError({ message: "boom", cause: { code: "42P01" } })).toBe(true);
    expect(isMissingTableError({ cause: { cause: { code: "P2021" } } })).toBe(true);
  });

  it("says no to every other failure", () => {
    // A dropped connection, a pool timeout, an auth failure and a unique
    // violation must all propagate as errors rather than opening the fallback.
    for (const code of ["P1001", "P1008", "P1010", "P2002", "28P01", "53300", undefined]) {
      expect(isMissingTableError({ code })).toBe(false);
    }
    expect(isMissingTableError(new Error("The table does not exist in the current database."))).toBe(
      false,
    );
    expect(isMissingTableError(null)).toBe(false);
    expect(isMissingTableError("P2021")).toBe(false);
  });

  it("does not loop on a self-referencing cause", () => {
    const circular: Record<string, unknown> = { message: "loop" };
    circular.cause = circular;
    expect(isMissingTableError(circular)).toBe(false);
  });
});

describe("the access gate resolves impersonation rather than assuming none", () => {
  // The bug this guards against: StaffContext.impersonating was returned as a
  // literal `null` on both paths, so mutateAs faithfully recorded "not
  // impersonating" for every view-as session. Nothing failed, no test went
  // red, and the audit trail was quietly wrong. Asserted against the source
  // because reaching getStaffContext's two return paths means mocking the
  // session, Prisma and the cookie store — and this is the exact regression.
  it("never returns a hardcoded impersonating: null", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const src = readFileSync(path.join(process.cwd(), "src/app/admin/_lib/access.ts"), "utf8");
    expect(src).toContain("currentImpersonationTarget");
    expect(src).not.toMatch(/^\s*impersonating: null,\s*$/m);
  });
});

describe("diffOf", () => {
  it("keeps the audit row readable by recording only what moved", () => {
    expect(diffOf({ status: "draft", title: "A" }, { status: "published", title: "A" })).toEqual({
      before: { status: "draft" },
      after: { status: "published" },
    });
  });
});
