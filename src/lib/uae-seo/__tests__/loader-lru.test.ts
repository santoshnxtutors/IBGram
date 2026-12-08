// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import slugShards from "../pages/slug-shards.json";

const readFile = vi.fn(async (file: string) => {
  const shard = Number(/shard-(\d{3})\.json$/.exec(file)?.[1]);
  const slugs = Object.entries(slugShards as Record<string, number>).filter(([, at]) => at === shard);
  return JSON.stringify(Object.fromEntries(slugs.map(([slug]) => [slug, { slug }])));
});
vi.mock("node:fs/promises", () => ({ readFile }));

/** The first slug of each of the first `n` shards. */
const firstSlugs = (n: number) => {
  const seen = new Map<number, string>();
  for (const [slug, at] of Object.entries(slugShards as Record<string, number>)) if (!seen.has(at)) seen.set(at, slug);
  return [...seen.entries()].sort((a, b) => a[0] - b[0]).slice(0, n).map(([, slug]) => slug);
};

beforeEach(() => {
  vi.resetModules();
  readFile.mockClear();
});

describe("UAE shard loader", () => {
  it("reads a shard once for concurrent requests and keeps it while it is recent", async () => {
    const { getUaeContent } = await import("../pages");
    const [slug] = firstSlugs(1);

    const [a, b] = await Promise.all([getUaeContent(slug), getUaeContent(slug)]);
    await getUaeContent(slug);

    expect(a).toEqual({ slug });
    expect(b).toBe(a);
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it("drops the least recently used shard past eight, so the heap stays bounded", async () => {
    const { getUaeContent } = await import("../pages");
    const slugs = firstSlugs(9);

    for (const slug of slugs) await getUaeContent(slug);
    expect(readFile).toHaveBeenCalledTimes(9);

    await getUaeContent(slugs[8]); // still cached
    await getUaeContent(slugs[0]); // evicted by the ninth
    expect(readFile).toHaveBeenCalledTimes(10);
  });

  it("does not keep a failed read, and never reads for an unwritten slug", async () => {
    const { getUaeContent } = await import("../pages");
    const [slug] = firstSlugs(1);
    readFile.mockRejectedValueOnce(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));

    await expect(getUaeContent(slug)).rejects.toThrow("ENOENT");
    await expect(getUaeContent(slug)).resolves.toEqual({ slug });
    await expect(getUaeContent("not-a-written-slug")).resolves.toBeUndefined();
    expect(readFile).toHaveBeenCalledTimes(2);
  });
});
