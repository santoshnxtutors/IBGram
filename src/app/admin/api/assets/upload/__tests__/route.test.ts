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
  optimiseImage: vi.fn(),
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
  optimiseImage: h.optimiseImage,
}));
vi.mock("@/lib/cache/affected-paths", () => ({ getAffectedPathsForAsset: () => ({ paths: [], tags: [] }) }));
vi.mock("@/lib/cache/revalidation", () => ({
  applyRevalidationTargets: (targets: unknown) => targets,
  jsonNoStore: (data: unknown, init?: ResponseInit) => Response.json(data, init),
}));

const { POST } = await import("../route");

function upload(
  name: string,
  type: string,
  body = "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
  fields: Record<string, string> = {},
) {
  const form = new FormData();
  form.set("file", new File([body], name, { type }));
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return POST(new Request("http://localhost/admin/api/assets/upload/", { method: "POST", body: form }) as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.uploadToCloudinary.mockRejectedValue(new Error("Cloudinary is not configured."));
  h.saveToDisk.mockResolvedValue({ provider: "local", key: "general/x-banner.png", url: "/api/media/general/x-banner.png" });
  h.optimiseImage.mockResolvedValue(null);
  // Runs the write against a stand-in transaction, so the row it would create comes back.
  h.mutateAs.mockImplementation(async (_ctx: unknown, op: { run: (tx: unknown) => unknown }) =>
    op.run({ asset: { create: async ({ data }: { data: unknown }) => data } }),
  );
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
    const response = await upload("banner.png", "image/png", "png-bytes", { altText: "Students at a whiteboard" });

    expect(response.status).toBe(200);
    expect(h.saveToDisk).toHaveBeenCalledTimes(1);
    expect((await response.json()).asset).toMatchObject({ altText: "Students at a whiteboard", mimeType: "image/png" });
  });
});

describe("alt text and optimisation (gap 77)", () => {
  it("refuses an image with no alt text, and stores nothing", async () => {
    for (const altText of [undefined, "   "]) {
      const response = await upload("banner.png", "image/png", "png-bytes", altText === undefined ? {} : { altText });

      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("Describe the image: alt text is required for every image upload.");
    }
    expect(h.uploadToCloudinary).not.toHaveBeenCalled();
    expect(h.saveToDisk).not.toHaveBeenCalled();
  });

  it("refuses alt text over 500 characters", async () => {
    const response = await upload("banner.png", "image/png", "png-bytes", { altText: "a".repeat(501) });

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("Alt text must be 500 characters or fewer.");
  });

  it("takes a PDF with no alt text", async () => {
    const response = await upload("syllabus.pdf", "application/pdf", "%PDF-1.4");

    expect(response.status).toBe(200);
    expect((await response.json()).asset).toMatchObject({ altText: null, mimeType: "application/pdf" });
  });

  it("stores a heavy image as it is when the server cannot resize, and tells the uploader", async () => {
    h.optimiseImage.mockResolvedValue("no-sharp");

    const response = await upload("banner.png", "image/png", "png-bytes", { altText: "Students at a whiteboard" });
    const body = await response.json();

    expect(body.asset).toMatchObject({ filename: "banner.png", mimeType: "image/png" });
    expect(body.optimisedFrom).toBeNull();
    expect(body.note).toMatch(/banner\.png is over the size budget/);
  });

  it("stores the re-encoded WebP when the image was over budget, and says so", async () => {
    const webp = new File(["webp-bytes"], "banner.webp", { type: "image/webp" });
    h.optimiseImage.mockResolvedValue({ file: webp, width: 2400, height: 1350 });

    const response = await upload("banner.png", "image/png", "x".repeat(4000), { altText: "Students at a whiteboard" });
    const body = await response.json();

    expect(h.saveToDisk).toHaveBeenCalledWith(webp, "general");
    expect(body.asset).toMatchObject({ filename: "banner.webp", mimeType: "image/webp", sizeBytes: webp.size, width: 2400, height: 1350 });
    expect(body.optimisedFrom).toEqual({ bytes: 4000, type: "image/png", filename: "banner.png" });
  });
});
