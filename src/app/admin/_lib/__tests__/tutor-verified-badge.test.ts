import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The public "Verified" badge is derived from approved documents under
 * `tutors.verify`. The tutor edit route is gated on `tutors.edit` (a manager
 * baseline) and used to write `verified` straight from the body. (The create
 * route lost the field too; its body now needs a login, so it is not driven here.)
 */

const writes = vi.hoisted(() => [] as Array<{ model: string; method: string; args: { data?: Record<string, unknown> } }>);

/** Any `tx.<model>.<method>(args)` is recorded; a few return what the route reads. */
const tx = vi.hoisted(
  () =>
    new Proxy(
      {},
      {
        get: (_root, model: string) =>
          new Proxy(
            {},
            {
              get: (_model, method: string) => async (args: { data?: Record<string, unknown> }) => {
                writes.push({ model, method, args });
                if (model === "tutor" && method === "findFirst") return { id: "t-1", slug: "asha", profile: null };
                return method === "findMany" ? [] : null;
              },
            },
          ),
      },
    ),
);

vi.mock("../admin-auth", () => ({ requireAdminRequest: () => ({ username: "manager" }) }));
vi.mock("../access", () => ({
  isResponse: (value: unknown) => value instanceof Response,
  requireCapabilityForApi: async () => ({ staffId: "staff-m", level: "manager", capabilities: new Set(["tutors.edit"]), scopes: [] }),
}));
vi.mock("../audit", () => ({
  mutateAs: async (_ctx: unknown, input: { run: (client: unknown) => Promise<unknown> }) => input.run(tx),
}));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/cache/revalidation", () => ({
  applyRevalidationTargets: () => [],
  jsonNoStore: (data: unknown, init?: ResponseInit) => Response.json(data, init),
}));

const { PATCH } = await import("../../api/tutors/[id]/route");

const req = (url: string, body: unknown) =>
  new Request(url, { method: "POST", body: JSON.stringify(body) }) as unknown as NextRequest;
const tutorWrite = (method: string) => writes.find((w) => w.model === "tutor" && w.method === method)?.args.data;

beforeEach(() => {
  writes.length = 0;
});

describe("tutors.edit cannot set the Verified badge", () => {
  it("PATCH {verified:true} saves the rest and leaves verified untouched", async () => {
    const response = await PATCH(req("http://localhost/admin/api/tutors/asha/", { verified: true, headline: "IB maths" }), {
      params: Promise.resolve({ id: "asha" }),
    });

    expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
    expect(tutorWrite("update")).toMatchObject({ headline: "IB maths" });
    expect(tutorWrite("update")).not.toHaveProperty("verified");
  });
});
