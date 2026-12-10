/**
 * @vitest-environment node
 *
 * A route handler: it runs on Node in production, and jsdom's File has no
 * arrayBuffer(), so it runs on Node here.
 */
import { existsSync, readFileSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The upload behind the three document rows on /tutor/verification.
 *
 * The checklist posted to /api/tutor/documents/ with nothing answering, so
 * every ID scan and degree certificate came back "We could not accept that
 * file" and no tutor could finish verification. What has to hold now:
 *
 *   1. **The checklist's URL has a route.** The bug was a client calling a
 *      path nothing served.
 *   2. **The file is private and the desk can open it.** It is written under
 *      storage/private and read back here through the same `readDocument` the
 *      admin document route uses.
 *   3. **The served type comes from our map**, never from the tutor's filename.
 *   4. **A refusal writes nothing**, and says what to do next.
 *   5. **A file never outlives a row that failed to write.**
 */

const h = vi.hoisted(() => ({
  getServerUser: vi.fn(),
  findTutor: vi.fn(),
  createVerification: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("@/lib/db", () => {
  const prisma = {
    tutor: { findFirst: h.findTutor },
    // `count` is the per-kind pending cap; nothing is pending in these specs.
    tutorVerification: { create: h.createVerification, count: vi.fn(async () => 0) },
  };
  return { prisma, default: prisma };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
// The documents module reaches the admin session through access.ts. Nothing
// here reads a staff session, so that chain is cut, as documents.test.ts does.
vi.mock("@/app/admin/_lib/admin-auth", () => ({ getAdminSession: vi.fn(async () => null) }));

const { POST } = await import("../route");
const { PRIVATE_ROOT } = await import("@/lib/documents/private-root");
const { readDocument } = await import("@/lib/documents/private-documents");

/** A made-up id, so everything this file writes sits in one folder it removes. */
const TUTOR_ID = "tutor-documents-route-test";
const TUTOR_DIR = path.join(PRIVATE_ROOT, "tutor-verifications", TUTOR_ID);

const JPEG_BYTES = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];
const jpeg = (name = "passport.jpg") => new File([new Uint8Array(JPEG_BYTES)], name, { type: "image/jpeg" });

/** A real multipart body, parsed by the route's own `request.formData()`. */
function upload(fields: { kind?: string; file?: File }) {
  const form = new FormData();
  if (fields.kind !== undefined) form.append("kind", fields.kind);
  if (fields.file) form.append("file", fields.file);
  return new Request("http://localhost/api/tutor/documents/", { method: "POST", body: form });
}

async function storedFiles(): Promise<string[]> {
  return readdir(TUTOR_DIR).catch(() => []);
}

beforeEach(async () => {
  vi.clearAllMocks();
  await rm(TUTOR_DIR, { recursive: true, force: true });
  h.getServerUser.mockResolvedValue({ id: "user-1", accountType: "tutor" });
  h.findTutor.mockResolvedValue({ id: TUTOR_ID });
  h.createVerification.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: "ver-1",
    status: "pending",
    ...data,
  }));
});

afterAll(async () => {
  await rm(TUTOR_DIR, { recursive: true, force: true });
});

describe("POST /api/tutor/documents/", () => {
  it("is the endpoint the verification checklist posts to", () => {
    const checklist = readFileSync(
      path.join(process.cwd(), "src", "app", "(dashboard)", "tutor", "verification", "Checklist.tsx"),
      "utf8",
    );
    const url = /fetch\("([^"]+)"/.exec(checklist)?.[1];
    expect(url).toBe("/api/tutor/documents/");
    // The defect was this file not existing: every upload got Next's HTML 404.
    const route = path.join(process.cwd(), "src", "app", ...url!.split("/").filter(Boolean), "route.ts");
    expect(existsSync(route)).toBe(true);
  });

  it("files an ID scan for review where only the verification desk can open it", async () => {
    const response = await POST(upload({ kind: "id-front", file: jpeg() }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(response.headers.get("Cache-Control")).toContain("no-store");

    // The tutor comes from the session, never from the request.
    expect(h.findTutor).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1", deletedAt: null } }),
    );

    expect(h.createVerification).toHaveBeenCalledTimes(1);
    const { data } = h.createVerification.mock.calls[0]![0];
    expect(data).toMatchObject({
      tutorId: TUTOR_ID,
      kind: "id-front",
      filename: "passport.jpg",
      mimeType: "image/jpeg",
      sizeBytes: JPEG_BYTES.length,
    });
    // No status: the column's default, "pending", is what queues it on the desk.
    expect(data).not.toHaveProperty("status");
    expect(data.storageKey).toMatch(new RegExp(`^tutor-verifications/${TUTOR_ID}/\\d+-[0-9a-f-]{36}\\.jpg$`));

    // What /admin/api/documents/<key> would serve: our bytes, from the private
    // root, typed from the extension.
    const document = await readDocument(data.storageKey);
    expect(document).not.toBeNull();
    expect([...document!.body]).toEqual(JPEG_BYTES);
    expect(document!.mimeType).toBe("image/jpeg");
  });

  it.each(["id-back", "degree"])("takes the %s document as well", async (kind) => {
    const pdf = new File(["%PDF-1.7"], "scan.pdf", { type: "application/pdf" });
    expect((await POST(upload({ kind, file: pdf }))).status).toBe(200);
    expect(h.createVerification.mock.calls[0]![0].data).toMatchObject({ kind, mimeType: "application/pdf" });
  });

  it("names the stored file from its type, never from what the tutor called it", async () => {
    const pdf = new File(["%PDF-1.7"], "scan.html", { type: "application/pdf" });
    expect((await POST(upload({ kind: "degree", file: pdf }))).status).toBe(200);

    const { storageKey, filename } = h.createVerification.mock.calls[0]![0].data;
    expect(storageKey).toMatch(/\.pdf$/);
    expect(storageKey).not.toContain("scan");
    // The tutor's own name is kept, for display only.
    expect(filename).toBe("scan.html");
  });

  it("refuses a type the desk cannot show safely, and writes nothing", async () => {
    const page = new File(["<script>alert(1)</script>"], "id.html", { type: "text/html" });
    const response = await POST(upload({ kind: "id-front", file: page }));

    expect(response.status).toBe(415);
    expect((await response.json()).error).toContain("JPG, PNG, WebP or PDF");
    expect(h.createVerification).not.toHaveBeenCalled();
    expect(await storedFiles()).toEqual([]);
  });

  it("refuses a file over 10MB with a sentence the tutor can act on", async () => {
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "scan.pdf", { type: "application/pdf" });
    const response = await POST(upload({ kind: "degree", file: big }));

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: "That file is over 10MB. Please send a smaller scan." });
    expect(h.createVerification).not.toHaveBeenCalled();
    expect(await storedFiles()).toEqual([]);
  });

  it.each([
    ["a kind the checklist never sends", { kind: "address", file: jpeg() }],
    ["a kind shaped like a path", { kind: "../../public", file: jpeg() }],
    ["no kind at all", { file: jpeg() }],
    ["no file", { kind: "id-front" }],
    ["an empty file", { kind: "id-front", file: new File([], "blank.jpg", { type: "image/jpeg" }) }],
  ])("refuses %s with a 400 and writes nothing", async (_label, fields) => {
    const response = await POST(upload(fields));

    expect(response.status).toBe(400);
    expect((await response.json()).error).toEqual(expect.any(String));
    expect(h.createVerification).not.toHaveBeenCalled();
    expect(await storedFiles()).toEqual([]);
  });

  it("answers only a signed-in tutor who has a profile", async () => {
    h.getServerUser.mockResolvedValueOnce(null);
    expect((await POST(upload({ kind: "id-front", file: jpeg() }))).status).toBe(401);

    h.getServerUser.mockResolvedValueOnce({ id: "user-2", accountType: "student" });
    expect((await POST(upload({ kind: "id-front", file: jpeg() }))).status).toBe(403);

    h.findTutor.mockResolvedValueOnce(null);
    expect((await POST(upload({ kind: "id-front", file: jpeg() }))).status).toBe(404);

    expect(h.createVerification).not.toHaveBeenCalled();
    expect(await storedFiles()).toEqual([]);
  });

  it("takes the file back off the disk and says so when the table is not migrated yet", async () => {
    h.createVerification.mockRejectedValueOnce(Object.assign(new Error("table missing"), { code: "P2021" }));
    const response = await POST(upload({ kind: "id-front", file: jpeg() }));

    expect(response.status).toBe(503);
    expect((await response.json()).error).toContain("nothing was saved");
    expect(await storedFiles()).toEqual([]);
  });

  it("does not hide any other database failure, and still leaves no orphaned scan", async () => {
    h.createVerification.mockRejectedValueOnce(new Error("connection terminated"));

    await expect(POST(upload({ kind: "id-front", file: jpeg() }))).rejects.toThrow("connection terminated");
    expect(await storedFiles()).toEqual([]);
  });
});
