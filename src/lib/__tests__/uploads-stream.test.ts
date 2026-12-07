// @vitest-environment node
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { UploadTooLargeError, saveToDisk, storeUpload, writeUpload } from "@/lib/uploads";

/**
 * Where an upload lands, and how.
 *
 *   1. **Written as it arrives.** A 25 MB chat file was held twice in the one
 *      Next process; a few dozen at once restarted it.
 *   2. **The limit is on the bytes**, not on what the client declared, and a
 *      refused upload leaves nothing on disk.
 *   3. **Chat files and homework are private**: the private directory, and
 *      never Cloudinary, which serves whatever it holds to anybody.
 */

let root = "";
const publicDir = () => path.join(root, "public");
const privateDir = () => path.join(root, "private");

function chunks(...sizes: number[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const size of sizes) controller.enqueue(new Uint8Array(size).fill(97));
      controller.close();
    },
  });
}

beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "uploads-"));
  vi.stubEnv("UPLOAD_DIR", publicDir());
  vi.stubEnv("UPLOAD_PRIVATE_DIR", privateDir());
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("writeUpload", () => {
  it("writes the stream to disk and reports the bytes it wrote", async () => {
    const stored = await writeUpload(chunks(4, 4, 2), "chat/c-1", "my photo.png");

    expect(stored.size).toBe(10);
    expect(stored.url).toMatch(/^\/api\/media\/chat\/c-1\/[a-z0-9]+-[0-9a-f]{8}-my_photo\.png$/);
    expect(readFileSync(path.join(privateDir(), stored.key), "utf8")).toBe("a".repeat(10));
  });

  it("stops at the limit, whatever was declared, and keeps nothing", async () => {
    await expect(writeUpload(chunks(8, 8, 8), "chat/c-2", "big.mp4", 20)).rejects.toBeInstanceOf(UploadTooLargeError);

    const folder = path.join(privateDir(), "chat", "c-2");
    expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([]);
  });
});

describe("where a file goes", () => {
  it("keeps homework and chat files private, and off Cloudinary even when it is configured", async () => {
    vi.stubEnv("CLOUDINARY_CLOUD_NAME", "demo");
    vi.stubEnv("CLOUDINARY_UPLOAD_PRESET", "preset");
    const cloud = vi.fn(async () => Response.json({ secure_url: "https://res.cloudinary.com/demo/x.pdf", public_id: "x" }));
    vi.stubGlobal("fetch", cloud);

    const stored = await storeUpload(new File(["answer"], "answer.pdf"), "homework/in/hw-1/u-1");

    expect(cloud).not.toHaveBeenCalled();
    expect(stored.provider).toBe("local");
    expect(existsSync(path.join(privateDir(), stored.key))).toBe(true);
    expect(existsSync(path.join(publicDir(), stored.key))).toBe(false);
    vi.stubEnv("CLOUDINARY_CLOUD_NAME", "");
  });

  it("leaves site media where it was", async () => {
    const stored = await saveToDisk(new File(["logo"], "logo.png"), "general");

    expect(existsSync(path.join(publicDir(), stored.key))).toBe(true);
  });
});
