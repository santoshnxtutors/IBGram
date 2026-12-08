// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The view-as hook in getServerUser: with the ticket cookie present, the
 * dashboard resolves as whoever `viewAsSession()` says — without asking the
 * backend and without a new-device alert to the person being viewed — and a
 * refused write surfaces as the refusal, not as somebody else's session.
 */

const h = vi.hoisted(() => ({ cookie: null as string | null, outside: false, viewAs: vi.fn(), fetch: vi.fn() }));

// No user-agent, so the fallback case does not reach the new-device check.
vi.mock("next/headers", () => ({
  headers: async () => {
    if (h.outside) throw new Error("`headers` was called outside a request scope.");
    return { get: (name: string) => (name === "cookie" ? h.cookie : null) };
  },
}));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: vi.fn(), recordEvent: vi.fn() }));
vi.mock("@/app/admin/_lib/impersonation", () => ({ viewAsSession: h.viewAs }));

const priya = { id: "user-priya", email: "priya@example.com", accountType: "student", roles: [], permissions: [] };

let server: typeof import("../server");

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("fetch", h.fetch);
  h.fetch.mockReset();
  h.viewAs.mockReset();
  h.outside = false;
  server = await import("../server");
});

/** Loaders ask this before a read receipt or a "first opened" stamp: staff looking is not the person looking. */
describe("isViewingAs", () => {
  it("is true only while the ticket is honoured", async () => {
    h.cookie = "ibgram_admin_impersonation=tok.sig";
    h.viewAs.mockResolvedValue({ user: priya, ticket: {} });
    await expect(server.isViewingAs()).resolves.toBe(true);

    h.viewAs.mockResolvedValue(null);
    await expect(server.isViewingAs()).resolves.toBe(false);
  });

  it("is false without the cookie, without loading view-as, and outside a request", async () => {
    h.cookie = "ibgram_session=tok_b";
    await expect(server.isViewingAs()).resolves.toBe(false);
    expect(h.viewAs).not.toHaveBeenCalled();

    h.outside = true;
    await expect(server.isViewingAs()).resolves.toBe(false);
  });
});

describe("getServerUser under a view-as ticket", () => {
  it("answers as the viewed user and never asks the backend", async () => {
    h.cookie = "ibgram_session=staff_own_session; ibgram_admin_impersonation=tok.sig";
    h.viewAs.mockResolvedValue({ user: priya, ticket: {} });

    await expect(server.getServerUser()).resolves.toMatchObject({ id: "user-priya" });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("falls back to the browser's own session when the ticket is not honoured", async () => {
    h.cookie = "ibgram_session=tok_a; ibgram_admin_impersonation=stale";
    h.viewAs.mockResolvedValue(null);
    h.fetch.mockResolvedValue(Response.json({ success: true, data: { user: { id: "user_1" } } }));

    await expect(server.getServerUser()).resolves.toMatchObject({ id: "user_1" });
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });

  it("lets a refused write fail as a refusal", async () => {
    h.cookie = "ibgram_admin_impersonation=tok.sig";
    h.viewAs.mockRejectedValue(new Error("This session is read-only, so the change was not made."));

    await expect(server.getServerUser()).rejects.toThrow(/read-only/);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("does not load view-as at all without its cookie", async () => {
    h.cookie = "ibgram_session=tok_b";
    h.fetch.mockResolvedValue(Response.json({ success: true, data: { user: { id: "user_2" } } }));

    await expect(server.getServerUser()).resolves.toMatchObject({ id: "user_2" });
    expect(h.viewAs).not.toHaveBeenCalled();
  });
});
