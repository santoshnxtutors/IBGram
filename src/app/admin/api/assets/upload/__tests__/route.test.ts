// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /admin/api/assets/upload, at the type check.
 *
 * A local upload is served back from www.ibgram.com through /api/media, so an
 * SVG with a <script> in it ran with the session of whoever opened its link,
 * the owner included. The type alone is the browser's claim, and the stored
 * file keeps the client's name, so a file declared image/png but named x.svg
 * was stored, and served, as an SVG too.
 */

const h = vi.hoisted(() => ({
  saveToDisk: vi.fn(),
  uploadToCloudinary: vi.fn(),
  mutateAs: vi.fn(),
}));

vi.mock("../../../../_lib/admin-auth", () => ({ requireAdminRequest: () => ({ userId: "staff-user" }) }));
vi.mock("../../../../_lib/access", () => ({
  requireCapabilityForApi: async () => ({ userId: "staff-user", staffId: "staff-1" }),
  isResponse: (value: unknown) => value instanceof Response,
}));
vi.mock("../../../../_lib/audit", () => ({ mutateAs: h.mutateAs }));
vi.mock("@/lib/uploads", () => ({
  safeFolder: () => "general",
  saveToDisk: h.saveToDisk,
  uploadToCloudinary: h.uploadToCloudinary,
}));
vi.mock("@/lib/cache/affected-paths", () => ({ getAffectedPathsForAsset: () => ({ paths: [], tags: [] }) }));
vi.mock("@/lib/cache/revalidation", () => ({
  applyRevalidationTargets: (targets: unknown) => targets,
  jsonNoStore: (data: unknown, init?: ResponseInit) => Response.json(data, init),
}));

const { POST } = await import("../route");

function upload(name: string, type: string, body = "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>") {
  const form = new FormData();
  form.set("file", new File([body], name, { type }));
  return POST(new Request("http://localhost/admin/api/assets/upload/", { method: "POST", body: form }) as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.uploadToCloudinary.mockRejectedValue(new Error("Cloudinary is not configured."));
  h.saveToDisk.mockResolvedValue({ provider: "local", key: "general/x-banner.png", url: "/api/media/general/x-banner.png" });
  h.mutateAs.mockResolvedValue({ id: "asset-1" });
});

describe("POST /admin/api/assets/upload", () => {
  it("refuses an SVG, and stores nothing", async () => {
    const response = await upload("pwn.svg", "image/svg+xml");

    expect(response.status).toBe(415);
    expect(h.uploadToCloudinary).not.toHaveBeenCalled();
    expect(h.saveToDisk).not.toHaveBeenCalled();
  });

  it("refuses an SVG that claims to be a PNG, because the stored file keeps its name", async () => {
    const response = await upload("x.svg", "image/png");

    expect(response.status).toBe(415);
    expect(h.saveToDisk).not.toHaveBeenCalled();
  });

  it("still takes a real PNG", async () => {
    const response = await upload("banner.png", "image/png", "png-bytes");

    expect(response.status).toBe(200);
    expect(h.saveToDisk).toHaveBeenCalledTimes(1);
  });
});
