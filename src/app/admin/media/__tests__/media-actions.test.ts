// @vitest-environment node
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Re-optimise, move, and the page-file search behind both.
 *
 * Never a database: the .env DATABASE_URL is production, so prisma is a stub
 * and every write runs against a stand-in transaction. The files are real,
 * in a temp upload directory, because "the address still serves an image" is
 * the thing being proved.
 */

const h = vi.hoisted(() => ({
  findUnique: vi.fn(),
  queryRaw: vi.fn(),
  updateMany: vi.fn(),
  executeRaw: vi.fn(),
  deleteMany: vi.fn(),
  loadJsonUsage: vi.fn(),
  mutateAs: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: { asset: { findUnique: h.findUnique }, $queryRaw: h.queryRaw } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/cache/revalidation", () => ({ applyRevalidationTargets: (targets: unknown) => targets }));
vi.mock("@/lib/cache/affected-paths", () => ({ getAffectedPathsForAsset: () => ({ paths: [], tags: [] }) }));
vi.mock("../../_lib/access", () => ({
  AccessDeniedError: class AccessDeniedError extends Error {},
  isUnmigratedSchemaError: () => false,
  requireCapability: async () => ({ userId: "staff-user" }),
  requireConfirmed: async () => ({ userId: "staff-user" }),
}));
vi.mock("../../_lib/audit", () => ({ AuditRequiredError: class AuditRequiredError extends Error {}, mutateAs: h.mutateAs }));
vi.mock("../json-usage", async (original) => ({
  ...(await original<typeof import("../json-usage")>()),
  loadJsonUsage: h.loadJsonUsage,
}));

const { reoptimiseAssetsAction, moveAssetsAction, deleteOrphanAssetAction } = await import("../actions");
const { scanForUploadAddresses, addressesMention } = await import("../json-usage");

let root: string;
let uploads: string;
let privateDir: string;

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "media-actions-"));
  uploads = path.join(root, "public-uploads");
  privateDir = path.join(root, "private-uploads");
  process.env.UPLOAD_DIR = uploads;
  process.env.UPLOAD_PRIVATE_DIR = privateDir;
});

afterAll(async () => {
  delete process.env.UPLOAD_DIR;
  delete process.env.UPLOAD_PRIVATE_DIR;
  await fs.rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  vi.clearAllMocks();
  h.updateMany.mockResolvedValue({ count: 1 });
  h.executeRaw.mockResolvedValue(0);
  h.deleteMany.mockResolvedValue({ count: 1 });
  h.queryRaw.mockResolvedValue([]);
  h.loadJsonUsage.mockResolvedValue({ status: "ready", files: 1, addresses: [] });
  // The write runs against a stand-in transaction, so what it would write comes back.
  h.mutateAs.mockImplementation(async (_ctx: unknown, op: { run: (tx: unknown) => unknown }) =>
    op.run({ asset: { updateMany: h.updateMany, deleteMany: h.deleteMany }, $executeRaw: h.executeRaw }),
  );
});

function form(fields: Record<string, string | string[]>): FormData {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) body.append(name, item);
  }
  return body;
}

async function writeUpload(key: string, bytes: Buffer): Promise<string> {
  const file = path.join(uploads, key);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, bytes);
  return file;
}

function assetRow(key: string, overrides: Record<string, unknown> = {}) {
  return {
    id: "asset-1",
    provider: "local",
    key,
    url: `/api/media/${key}`,
    filename: path.basename(key),
    mimeType: "image/jpeg",
    sizeBytes: 5_000_000,
    width: 3200,
    height: 2000,
    altText: "A tutor at a whiteboard",
    metadata: null,
    ...overrides,
  };
}

describe("page-file search", () => {
  it("finds an asset key in a fixture JSON page, escaped slashes and chunk boundaries included", async () => {
    const corpus = path.join(root, "corpus");
    await fs.mkdir(path.join(corpus, "lib", "uae-seo", "pages"), { recursive: true });
    // Padding pushes the address across the 64-character chunks used below.
    await fs.writeFile(
      path.join(corpus, "lib", "uae-seo", "pages", "dubai.json"),
      JSON.stringify({ slug: "dubai", padding: "x".repeat(50), hero: "/api/media/blog/k1-aabbccdd-hero.jpg" }).replace(/\//g, "\\/"),
    );
    await fs.writeFile(path.join(corpus, "notes.md"), "/api/media/blog/not-searched.jpg");

    const index = await scanForUploadAddresses(corpus, 64);

    expect(index.files).toBe(1);
    expect(addressesMention(index.addresses, "blog/k1-aabbccdd-hero.jpg")).toBe(true);
    expect(addressesMention(index.addresses, "general/k2-00112233-other.jpg")).toBe(false);
    expect(addressesMention(index.addresses, "blog/not-searched.jpg")).toBe(false);
  });
});

describe("re-optimise", () => {
  it("makes a heavy JPEG smaller at the same address, in the same format, and keeps the original", async () => {
    const key = "blog/k1-aabbccdd-hero.jpg";
    const heavy = await sharp({
      create: { width: 2600, height: 600, channels: 3, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: 40 } },
    })
      .jpeg({ quality: 98 })
      .toBuffer();
    const file = await writeUpload(key, heavy);
    h.findUnique.mockResolvedValue(assetRow(key, { sizeBytes: heavy.length }));

    const result = await reoptimiseAssetsAction(form({ id: "asset-1" }));

    expect(result.ok).toBe(true);
    const after = await fs.readFile(file);
    expect(after.length).toBeLessThan(heavy.length);
    // Same path, still a JPEG: every page pointing at the address keeps working.
    expect((await sharp(after).metadata()).format).toBe("jpeg");
    expect((await sharp(after).metadata()).width).toBe(2400);
    expect(result.lines?.[0]).toMatch(/→/);
    // The key and url are untouched; only the measured facts change.
    expect(h.updateMany).toHaveBeenCalledWith({
      where: { id: "asset-1", key },
      data: { sizeBytes: after.length, width: 2400, height: 554 },
    });
    expect(await fs.readFile(path.join(privateDir, "media-originals", key))).toEqual(heavy);
  });

  it("refuses a Cloudinary file and an image within budget", async () => {
    h.findUnique.mockResolvedValueOnce(assetRow("ibgram/blog/x", { provider: "cloudinary" }));
    h.findUnique.mockResolvedValueOnce(assetRow("blog/small.jpg", { sizeBytes: 1000, width: 800 }));

    const result = await reoptimiseAssetsAction(form({ id: ["a", "b"] }));

    expect(result.ok).toBe(false);
    expect(result.lines).toEqual([expect.stringMatching(/Cloudinary/), expect.stringMatching(/within the size budget/)]);
    expect(h.mutateAs).not.toHaveBeenCalled();
  });
});

describe("move to folder", () => {
  const key = "general/k3-11223344-photo.jpg";
  const request = form({ id: "asset-1", folder: "Blog", reason: "Filing blog images together" });

  it("moves, rewrites exact address copies, and leaves the old address working", async () => {
    await writeUpload(key, Buffer.from("not really a jpeg"));
    h.findUnique.mockResolvedValue(assetRow(key));
    h.executeRaw.mockResolvedValueOnce(1);

    const result = await moveAssetsAction(request);

    expect(result.ok).toBe(true);
    expect(result.lines?.[0]).toBe("k3-11223344-photo.jpg: moved to blog. 1 saved link was updated.");
    expect(h.updateMany).toHaveBeenCalledWith({
      where: { id: "asset-1", key },
      data: {
        key: "blog/k3-11223344-photo.jpg",
        url: "/api/media/blog/k3-11223344-photo.jpg",
        metadata: { previousKeys: [key] },
      },
    });
    // Ten exact-match rewrites: five address columns, two address shapes each.
    expect(h.executeRaw).toHaveBeenCalledTimes(10);
    await expect(fs.readFile(path.join(uploads, "blog", "k3-11223344-photo.jpg"), "utf8")).resolves.toBe("not really a jpeg");
    await expect(fs.readFile(path.join(uploads, key), "utf8")).resolves.toBe("not really a jpeg");
  });

  it("moves back into a folder it came from, reusing its own old address", async () => {
    const current = "blog/k8-0a0b0c0d-back.jpg";
    const earlier = "general/k8-0a0b0c0d-back.jpg";
    await writeUpload(current, Buffer.from("current bytes"));
    await writeUpload(earlier, Buffer.from("older bytes"));
    h.findUnique.mockResolvedValue(assetRow(current, { metadata: { previousKeys: [earlier] } }));

    const result = await moveAssetsAction(form({ id: "asset-1", folder: "general", reason: "Putting it back where it was" }));

    expect(result.ok).toBe(true);
    expect(h.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ key: earlier, metadata: { previousKeys: [current] } }) }),
    );
    await expect(fs.readFile(path.join(uploads, earlier), "utf8")).resolves.toBe("current bytes");
  });

  it("refuses when the page files could not be searched — usage unknown", async () => {
    h.findUnique.mockResolvedValue(assetRow("general/k4-55667788-a.jpg"));
    h.loadJsonUsage.mockResolvedValue({ status: "unavailable", reason: "No page files were found on this server to search." });

    const result = await moveAssetsAction(request);

    expect(result.ok).toBe(false);
    expect(result.lines?.[0]).toMatch(/where it is used is not known/);
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("refuses when a JSON page file points at it", async () => {
    h.findUnique.mockResolvedValue(assetRow("general/k5-99aabbcc-b.jpg"));
    h.loadJsonUsage.mockResolvedValue({ status: "ready", files: 9, addresses: ["/api/media/general/k5-99aabbcc-b.jpg"] });

    const result = await moveAssetsAction(request);

    expect(result.ok).toBe(false);
    expect(result.lines?.[0]).toMatch(/page file/);
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("refuses when body text in the database mentions it, or the search fails", async () => {
    h.findUnique.mockResolvedValue(assetRow("general/k6-ddeeff00-c.jpg"));
    h.queryRaw.mockResolvedValueOnce([{ label: "a blog post" }]);
    const mentioned = await moveAssetsAction(request);
    expect(mentioned.lines?.[0]).toMatch(/written into a blog post/);

    h.queryRaw.mockRejectedValueOnce(new Error('relation "FooterBlock" does not exist'));
    const unknown = await moveAssetsAction(request);
    expect(unknown.lines?.[0]).toMatch(/not known/);

    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("refuses a private or reserved folder before reading any file", async () => {
    const result = await moveAssetsAction(form({ id: "asset-1", folder: "job-applications", reason: "Filing blog images together" }));
    expect(result).toEqual({ ok: false, error: "That folder name is reserved. Pick another." });
    expect(h.findUnique).not.toHaveBeenCalled();
  });
});

describe("delete", () => {
  it("refuses a file a JSON page file points at", async () => {
    h.findUnique.mockResolvedValue(assetRow("general/k7-01020304-d.jpg"));
    h.loadJsonUsage.mockResolvedValue({ status: "ready", files: 9, addresses: ["/uploads/general/k7-01020304-d.jpg"] });

    const result = await deleteOrphanAssetAction(form({ id: "asset-1", reason: "Clearing unused files", confirm: "DELETE" }));

    expect(result.ok).toBe(false);
    expect(h.deleteMany).not.toHaveBeenCalled();
  });
});
