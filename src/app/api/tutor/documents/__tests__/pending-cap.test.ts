/**
 * @vitest-environment node
 */
import { readdir, rm } from "node:fs/promises";
import path from "node:path";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A tutor with a draft profile could loop uploads: each one is up to 10MB on
 * the app server's disk and a pending row in the verification desk's queue.
 * Three unreviewed files per kind, then a refusal that writes nothing.
 */

const h = vi.hoisted(() => ({ pending: 0, create: vi.fn() }));

vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => ({ id: "user-1", accountType: "tutor" }) }));
vi.mock("@/lib/db", () => {
  const prisma = {
    tutor: { findFirst: async () => ({ id: "tutor-pending-cap-test" }) },
    tutorVerification: { count: async () => h.pending, create: h.create },
  };
  return { prisma, default: prisma };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/app/admin/_lib/admin-auth", () => ({ getAdminSession: vi.fn(async () => null) }));

const { POST } = await import("../route");
const { PRIVATE_ROOT } = await import("@/lib/documents/private-root");

const DIR = path.join(PRIVATE_ROOT, "tutor-verifications", "tutor-pending-cap-test");

function upload() {
  const form = new FormData();
  form.append("kind", "id-front");
  form.append("file", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "passport.jpg", { type: "image/jpeg" }));
  return new Request("http://localhost/api/tutor/documents/", { method: "POST", body: form });
}

beforeEach(async () => {
  h.create.mockReset().mockResolvedValue({ id: "ver-1" });
  await rm(DIR, { recursive: true, force: true });
});

afterAll(async () => {
  await rm(DIR, { recursive: true, force: true });
});

describe("POST /api/tutor/documents/ pending cap", () => {
  it("refuses a fourth unreviewed file of one kind, and writes nothing", async () => {
    h.pending = 3;

    const response = await POST(upload());

    expect(response.status).toBe(429);
    expect((await response.json()).error).toContain("waiting for review");
    expect(h.create).not.toHaveBeenCalled();
    expect(await readdir(DIR).catch(() => [])).toEqual([]);
  });

  it("still takes a re-sent scan below the cap", async () => {
    h.pending = 2;

    expect((await POST(upload())).status).toBe(200);
    expect(h.create).toHaveBeenCalledTimes(1);
  });
});
