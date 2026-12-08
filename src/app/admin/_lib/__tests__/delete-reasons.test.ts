import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * A delete cannot be undone, so it carries a typed reason onto its audit row
 * (gap 3), and a row that is live on the site needs "Publish content" to be
 * changed or deleted, not just "Edit content" (gap 7).
 */

vi.mock("../admin-auth", () => ({ getAdminSession: vi.fn(async () => null) }));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("next/headers", () => ({
  headers: async () => ({ get: () => null }),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const { requireReason } = await import("../audit");
const { refusePublishWithoutRights } = await import("../access");

type Ctx = Parameters<typeof refusePublishWithoutRights>[0];
const editor = { capabilities: new Set(["content.edit"]) } as unknown as Ctx;
const publisher = { capabilities: new Set(["content.edit", "content.publish"]) } as unknown as Ctx;

const del = (body?: unknown) =>
  new Request("http://localhost/admin/api/x/1", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });

describe("requireReason", () => {
  it.each([
    ["no body", undefined],
    ["a body that is not JSON", "not json"],
    ["no reason", {}],
    ["a reason that is not a sentence", { reason: "  x  " }],
    ["a reason that is not text", { reason: 12345678 }],
  ])("answers 422 to %s", async (_label, body) => {
    const result = await requireReason(del(body));
    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(422);
    expect((await (result as Response).json()).error).toContain("at least 8 characters");
  });

  it("returns the trimmed reason", async () => {
    expect(await requireReason(del({ reason: "  Duplicate of an older lead  " }))).toBe("Duplicate of an older lead");
  });
});

describe("refusePublishWithoutRights with the row's current status", () => {
  it("refuses an edit or delete of a live row without content.publish", async () => {
    for (const status of ["draft", null]) {
      const refused = refusePublishWithoutRights(editor, status, "published");
      expect(refused?.status).toBe(403);
      expect((await refused!.json()).error).toContain("live on the site");
    }
  });

  it("still refuses publishing a draft without content.publish", async () => {
    const refused = refusePublishWithoutRights(editor, "published", "draft");
    expect(refused?.status).toBe(403);
    expect((await refused!.json()).error).toContain("Publishing needs");
  });

  it("lets an editor change or delete a draft", () => {
    expect(refusePublishWithoutRights(editor, "draft", "draft")).toBeNull();
    expect(refusePublishWithoutRights(editor, null, "draft")).toBeNull();
    expect(refusePublishWithoutRights(editor, "draft")).toBeNull();
  });

  it("lets a publisher change a live row", () => {
    expect(refusePublishWithoutRights(publisher, "draft", "published")).toBeNull();
    expect(refusePublishWithoutRights(publisher, null, "published")).toBeNull();
  });
});

describe("every admin hard delete asks for a reason", () => {
  const API_ROOT = path.join(process.cwd(), "src/app/admin/api");
  const routes = (dir: string, out: string[] = []): string[] => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) routes(full, out);
      else if (entry.name === "route.ts") out.push(full);
    }
    return out;
  };

  it("marks each DELETE that deletes rows inside mutateAs as destructive, with the request's reason", () => {
    const deletes = routes(API_ROOT).flatMap((file) => {
      const handler = readFileSync(file, "utf8").match(/export async function DELETE\b[\s\S]*?\n}/m)?.[0];
      return handler && /tx\.\w+\.(delete|deleteMany)\(/.test(handler) ? [{ file, handler }] : [];
    });
    // Guards against a broken matcher passing by finding nothing.
    expect(deletes.length).toBeGreaterThan(10);

    const unexplained = deletes
      .filter(({ handler }) => !handler.includes("destructive: true") || !/requireReason\(request\)|reason\b/.test(handler))
      .map(({ file }) => path.relative(process.cwd(), file).split(path.sep).join("/"));
    expect(unexplained).toEqual([]);
  });
});
