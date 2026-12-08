import type { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

/** PATCH / DELETE of a row that is gone answers 404; Prisma's P2025 made it a 500. */

const mutateAs = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db", () => {
  const missing = { findUnique: async () => null };
  return { prisma: { faqItem: missing, homepageSection: missing, successStory: missing } };
});
vi.mock("@/app/admin/_lib/admin-auth", () => ({ requireAdminRequest: () => ({ username: "op" }) }));
vi.mock("@/app/admin/_lib/access", () => ({
  isResponse: (value: unknown) => value instanceof Response,
  requireCapabilityForApi: async () => ({ staffId: "s-1", capabilities: new Set(), scopes: [] }),
  refusePublishWithoutRights: () => null,
}));
vi.mock("@/app/admin/_lib/audit", () => ({ mutateAs, requireReason: async () => "No longer needed." }));
vi.mock("@/lib/cache/affected-paths", () => ({}));
vi.mock("@/lib/cache/revalidation", () => ({
  applyRevalidationTargets: () => [],
  jsonNoStore: (data: unknown, init?: ResponseInit) => Response.json(data, init),
}));

const routes = {
  faqs: await import("../[id]/route"),
  homepage: await import("../../homepage/[id]/route"),
  "success-stories": await import("../../success-stories/[id]/route"),
};

describe.each(Object.entries(routes))("%s item route", (_name, route) => {
  it.each(["PATCH", "DELETE"] as const)("%s of a missing row is a 404 and writes nothing", async (method) => {
    const request = new Request("http://localhost/x/", { method, body: "{}" }) as unknown as NextRequest;
    const response = await route[method](request, { params: Promise.resolve({ id: "gone" }) });
    expect(response.status).toBe(404);
    expect(mutateAs).not.toHaveBeenCalled();
  });
});
