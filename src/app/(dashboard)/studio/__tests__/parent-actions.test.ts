import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Sit in" from the parent portal: validated, signed in, and always ending at
 * the classroom's own door, which says whether they are early, waiting for
 * the tutor, or not on this class.
 */

const h = vi.hoisted(() => ({
  user: { id: "parent-1" } as { id: string } | null,
  seat: vi.fn(async () => ({ ok: true })),
}));

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  },
}));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => h.user) }));
vi.mock("@/lib/studio/parent-seat", () => ({ seatParent: h.seat }));

const { sitInAsParentAction } = await import("../parent-actions");

async function press(sessionId: unknown): Promise<string> {
  const form = new FormData();
  if (typeof sessionId === "string") form.set("sessionId", sessionId);
  try {
    await sitInAsParentAction(form);
  } catch (error) {
    return (error as { to: string }).to;
  }
  throw new Error("expected a redirect");
}

beforeEach(() => {
  h.user = { id: "parent-1" };
  h.seat.mockClear();
});

describe("sitInAsParentAction", () => {
  it("asks for the seat as the signed-in account, then opens the class", async () => {
    expect(await press("sess-1")).toBe("/studio/sess-1/");
    expect(h.seat).toHaveBeenCalledWith("sess-1", "parent-1");
  });

  it("sends a signed-out visitor to sign in, and seats nobody", async () => {
    h.user = null;
    expect(await press("sess-1")).toBe("/login/?returnTo=%2Fparent%2F");
    expect(h.seat).not.toHaveBeenCalled();
  });

  it("goes back to the portal for a form with no class in it", async () => {
    expect(await press(undefined)).toBe("/parent/");
    expect(await press("x".repeat(65))).toBe("/parent/");
    expect(h.seat).not.toHaveBeenCalled();
  });
});
