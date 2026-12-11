import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Every tutor page brings its own loading.tsx.
 *
 * A page without one falls back to the nearest ancestor's, and the nearest
 * ancestor of every tutor page is Today: without its own, a page flashes
 * Today's skeleton first, which reads as the dashboard lagging. A page's own skeleton (or, for a page with no data, the page itself)
 * is what Next prefetches and shows the moment a tab is clicked.
 */
const ROOT = path.join(process.cwd(), "src/app/(dashboard)/tutor");

function pageFolders(dir: string): string[] {
  const found = existsSync(path.join(dir, "page.tsx")) ? [dir] : [];
  for (const entry of readdirSync(dir)) {
    const child = path.join(dir, entry);
    if (entry === "__tests__" || entry.startsWith("_") || !statSync(child).isDirectory()) continue;
    found.push(...pageFolders(child));
  }
  return found;
}

describe("tutor loading boundaries", () => {
  it("finds the tutor pages, so an empty walk cannot pass", () => {
    expect(pageFolders(ROOT).length).toBeGreaterThan(10);
  });

  it("gives every tutor page its own loading.tsx", () => {
    const missing = pageFolders(ROOT)
      .filter((dir) => !existsSync(path.join(dir, "loading.tsx")))
      .map((dir) => path.relative(ROOT, dir) || "(today)");
    expect(missing).toEqual([]);
  });
});
