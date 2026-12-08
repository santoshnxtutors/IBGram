// @vitest-environment node
import { randomBytes } from "node:crypto";

import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { HEAVY_WIDTH } from "@/lib/media/assets";
import { optimiseImage } from "@/lib/uploads";

/**
 * `optimiseImage` with the real sharp (gap 77): an over-budget upload is
 * stored as a smaller WebP; anything it should leave alone comes back null,
 * which the upload route reads as "store the file as it came".
 */

async function png(width: number, height: number, alpha = false): Promise<File> {
  // Blurred noise behaves like a photo: PNG cannot compress it (about 3 MB
  // here), lossy WebP can. A regular pattern would not — PNG shrinks that to
  // almost nothing and WebP comes out larger.
  const channels = alpha ? 4 : 3;
  const data = await sharp(randomBytes(width * height * channels), { raw: { width, height, channels } })
    .blur(1.5)
    .png()
    .toBuffer();
  return new File([new Uint8Array(data)], "hero shot.png", { type: "image/png" });
}

describe("optimiseImage", () => {
  it("re-encodes an over-wide, over-weight PNG to a smaller WebP no wider than the budget", async () => {
    const input = await png(3200, 400);

    const result = await optimiseImage(input);

    expect(result).not.toBeNull();
    expect(result!.file.type).toBe("image/webp");
    expect(result!.file.name).toBe("hero shot.webp");
    expect(result!.file.size).toBeLessThan(input.size);
    expect(result!.width).toBe(HEAVY_WIDTH);
    expect(result!.height).toBe(300);
    const meta = await sharp(Buffer.from(await result!.file.arrayBuffer())).metadata();
    expect(meta.format).toBe("webp");
  });

  it("keeps a transparent PNG transparent", async () => {
    const result = await optimiseImage(await png(2600, 300, true));

    const meta = await sharp(Buffer.from(await result!.file.arrayBuffer())).metadata();
    expect(meta.hasAlpha).toBe(true);
  });

  it("leaves an image within budget, a GIF and a PDF alone", async () => {
    const small = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#123456" } }).png().toBuffer();

    expect(await optimiseImage(new File([new Uint8Array(small)], "dot.png", { type: "image/png" }))).toBeNull();
    expect(await optimiseImage(new File(["GIF89a"], "spin.gif", { type: "image/gif" }))).toBeNull();
    expect(await optimiseImage(new File(["%PDF-1.4"], "notes.pdf", { type: "application/pdf" }))).toBeNull();
  });

  it("stores a file it cannot decode as it came", async () => {
    expect(await optimiseImage(new File(["not really a jpeg"], "broken.jpg", { type: "image/jpeg" }))).toBeNull();
  });
});
