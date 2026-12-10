// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * access.manage given to a non-owner is for looking after juniors. These
 * actions used to check only the capability and then act on any staffId, so a
 * lead holding it could grant themselves every capability, or hand a junior
 * account they control a door they cannot open themselves.
 */

const h = vi.hoisted(() => ({
  mutate: vi.fn(async () => ({ count: 1 })),
  staff: new Map<string, { level: string; userId: string; reportsToId: string | null }>([
    ["s-owner", { level: "owner", userId: "u-owner", reportsToId: null }],
    ["s-lead", { level: "lead", userId: "u-lead", reportsToId: "s-owner" }],
    ["s-lead2", { level: "lead", userId: "u-lead2", reportsToId: "s-owner" }],
    ["s-op", { level: "operator", userId: "u-op", reportsToId: "s-lead" }],
  ]),
  scopes: new Map<string, { staffId: string }>([["sc-lead", { staffId: "s-lead" }]]),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("../audit", () => ({ mutate: h.mutate }));
vi.mock("@/lib/db", () => ({
  prisma: {
    staffMember: {
      findUnique: async ({ where }: { where: { id: string } }) => h.staff.get(where.id) ?? null,
      findMany: async () => [...h.staff].map(([id, row]) => ({ id, status: "active", ...row })),
    },
    staffScope: { findUnique: async ({ where }: { where: { id: string } }) => h.scopes.get(where.id) ?? null },
  },
}));
vi.mock("../access", async () => {
  const { effectiveCapabilities } = await import("../capabilities");
  const lead = {
    staffId: "s-lead",
    username: "lead",
    level: "lead",
    // The Senior Admin role, plus access.manage by name.
    capabilities: new Set([...effectiveCapabilities("lead"), "access.manage"]),
  };
  return {
    AccessDeniedError: class extends Error {},
    requireConfirmed: async () => lead,
    requireCapability: async () => lead,
    getStaffContext: async () => lead,
  };
});

const { endScopeAction, grantCapabilityAction, revokeSessionsAction } = await import("../staff-actions");
const { FINANCE_REFUSAL, SELF_EDIT_REFUSAL } = await import("../access-rules");

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries({ reason: "Covering the Mumbai desk", ...fields })) data.set(key, value);
  return data;
}

const refusedFor = (error: string | RegExp) => ({ ok: false, error: typeof error === "string" ? error : expect.stringMatching(error) });

beforeEach(() => h.mutate.mockClear());

describe("a lead holding access.manage", () => {
  it("cannot grant to their own record, not even to keep a grant that is about to expire", async () => {
    expect(await grantCapabilityAction(form({ staffId: "s-lead", capability: "access.manage" }))).toEqual(
      refusedFor(SELF_EDIT_REFUSAL),
    );
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it("cannot grant a junior a capability they do not hold themselves", async () => {
    expect(await grantCapabilityAction(form({ staffId: "s-op", capability: "pii.reveal" }))).toEqual(
      refusedFor("You can only give access you hold yourself."),
    );
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it("cannot grant anyone finance: only an L0 can", async () => {
    expect(await grantCapabilityAction(form({ staffId: "s-op", capability: "money.approve" }))).toEqual(
      refusedFor(FINANCE_REFUSAL),
    );
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it("can still grant a junior one they do hold", async () => {
    expect(await grantCapabilityAction(form({ staffId: "s-op", capability: "reviews.moderate" }))).toMatchObject({ ok: true });
    expect(h.mutate).toHaveBeenCalledTimes(1);
  });

  it("cannot end their own scope, sign themselves out, or sign out a peer", async () => {
    // The scope's owner comes from the row; the form's staffId is not trusted.
    expect(await endScopeAction(form({ scopeId: "sc-lead", staffId: "s-op" }))).toEqual(refusedFor(SELF_EDIT_REFUSAL));
    expect(await revokeSessionsAction(form({ staffId: "s-lead" }))).toEqual(refusedFor(SELF_EDIT_REFUSAL));
    expect(await revokeSessionsAction(form({ staffId: "s-lead2" }))).toEqual(
      refusedFor("You can only manage people below your own level (L1)."),
    );
    expect(h.mutate).not.toHaveBeenCalled();
  });
});
