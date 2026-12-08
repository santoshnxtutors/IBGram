// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * PATCH and DELETE /admin/api/blog/[id].
 *
 *   - A delete carries a typed reason onto its audit row, or nothing happens.
 *   - A post that is live on the site needs "Publish content" to be edited or
 *     deleted. Before, only the move TO published was checked, so an editor
 *     could rewrite or hard-delete a live post.
 *
 * The database is mocked: .env points at production.
 */

const h = vi.hoisted(() => ({
  capabilities: new Set<string>(["content.edit"]),
  existing: { slug: "ib-maths-tips", status: "draft", country: null } as { slug: string; status: string; country: string | null } | null,
  mutateAs: vi.fn(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run({ blogPost: { delete: vi.fn(async () => ({ id: "post-1" })), update: vi.fn(async () => ({ id: "post-1" })) } }),
  ),
  findUnique: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ prisma: { blogPost: { findUnique: h.findUnique } } }));
vi.mock("@/lib/cache/affected-paths", () => ({ getAffectedPathsForBlog: vi.fn(() => ({ paths: [], tags: [] })) }));
vi.mock("@/lib/cache/revalidation", () => ({
  applyRevalidationTargets: vi.fn(() => ({ paths: [], tags: [] })),
  jsonNoStore: (body: unknown, init?: ResponseInit) => Response.json(body, init),
}));
vi.mock("../../../_lib/admin-auth", () => ({ requireAdminRequest: () => ({ ok: true }) }));
vi.mock("../../../_lib/access", async () => {
  // The real live-row rule; only the session is faked.
  const { refusePublishWithoutRights } = await vi.importActual<typeof import("../../../_lib/access")>("../../../_lib/access");
  return {
    requireCapabilityForApi: async () => ({ staffId: "staff-1", userId: "user-1", capabilities: h.capabilities }),
    isResponse: (value: unknown) => value instanceof Response,
    refusePublishWithoutRights,
  };
});
vi.mock("../../../_lib/audit", async () => {
  const { requireReason } = await vi.importActual<typeof import("../../../_lib/audit")>("../../../_lib/audit");
  return { mutateAs: h.mutateAs, requireReason };
});
vi.mock("next/headers", () => ({ headers: async () => ({ get: () => null }), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const { DELETE, PATCH } = await import("../[id]/route");

const params = { params: Promise.resolve({ id: "post-1" }) };
const request = (method: string, body?: unknown) =>
  new Request("http://localhost/admin/api/blog/post-1", {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  h.capabilities = new Set(["content.edit"]);
  h.existing = { slug: "ib-maths-tips", status: "draft", country: null };
  h.findUnique.mockImplementation(async () => h.existing);
});

describe("DELETE /admin/api/blog/[id]", () => {
  it("answers 422 without a reason, and deletes nothing", async () => {
    const res = await DELETE(request("DELETE"), params);
    expect(res.status).toBe(422);
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("deletes a draft with the reason on the audit row, marked destructive", async () => {
    const res = await DELETE(request("DELETE", { reason: "Duplicate of the March post" }), params);
    expect(res.status).toBe(200);
    expect(h.mutateAs.mock.calls[0]![1]).toMatchObject({
      action: "blog.delete",
      reason: "Duplicate of the March post",
      destructive: true,
      before: { slug: "ib-maths-tips", status: "draft" },
    });
  });

  it("refuses an editor deleting a live post", async () => {
    h.existing = { slug: "ib-maths-tips", status: "published", country: null };
    const res = await DELETE(request("DELETE", { reason: "Out of date, replaced" }), params);
    expect(res.status).toBe(403);
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("lets a publisher delete a live post", async () => {
    h.capabilities = new Set(["content.edit", "content.publish"]);
    h.existing = { slug: "ib-maths-tips", status: "published", country: null };
    const res = await DELETE(request("DELETE", { reason: "Out of date, replaced" }), params);
    expect(res.status).toBe(200);
  });
});

describe("PATCH /admin/api/blog/[id]", () => {
  it("refuses an editor changing a live post, even without touching its status", async () => {
    h.existing = { slug: "ib-maths-tips", status: "published", country: null };
    const res = await PATCH(request("PATCH", { title: "A new title" }), params);
    expect(res.status).toBe(403);
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("lets an editor change a draft", async () => {
    const res = await PATCH(request("PATCH", { title: "A new title" }), params);
    expect(res.status).toBe(200);
    expect(h.mutateAs).toHaveBeenCalledTimes(1);
  });

  it("names the rule a bad field breaks", async () => {
    const res = await PATCH(request("PATCH", { readingTimeMinutes: 0 }), params);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Reading time is at least 1 minute.");
  });
});
