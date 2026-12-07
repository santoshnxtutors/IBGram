/**
 * @vitest-environment node
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Every photo upload is a new file. Replacing one used to leave the old file
 * behind, so a loop of uploads filled the app server's disk.
 */

vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => ({ id: "user-0000abcd", accountType: "student" }) }));
vi.mock("@/lib/db", () => {
  const prisma = {
    user: {
      findUnique: async () => ({ avatarUrl: "/api/media/student-photos/0000abcd-old.jpg" }),
      update: async () => ({}),
    },
  };
  return { prisma, default: prisma };
});
vi.mock("@/lib/cache/revalidation", () => ({
  revalidateTutorSelfEdit: () => {},
  jsonNoStore: (data: unknown, init?: ResponseInit) => Response.json(data, init),
}));

const { POST } = await import("../route");

let root = "";

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "photo-replace-"));
  process.env.UPLOAD_DIR = root;
  await mkdir(path.join(root, "student-photos"), { recursive: true });
  await writeFile(path.join(root, "student-photos", "0000abcd-old.jpg"), "old");
});

afterAll(async () => {
  delete process.env.UPLOAD_DIR;
  await rm(root, { recursive: true, force: true });
});

describe("POST /api/profile/photo/", () => {
  it("removes the photo it replaces", async () => {
    const form = new FormData();
    form.append("photo", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1])], "me.jpg", { type: "image/jpeg" }));

    const response = await POST(new Request("http://localhost/api/profile/photo/", { method: "POST", body: form }) as unknown as NextRequest);

    expect(response.status).toBe(200);
    const { url } = (await response.json()) as { url: string };
    expect(existsSync(path.join(root, "student-photos", "0000abcd-old.jpg"))).toBe(false);
    expect(await readdir(path.join(root, "student-photos"))).toEqual([path.basename(url)]);
  });
});
