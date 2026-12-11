import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Every student page brings its own loading.tsx.
 *
 * A page without one falls back to the nearest ancestor's, and the nearest
 * ancestor of every student page is Home: opening Resources showed "Home" and
 * Home's navy skeleton before Resources appeared, which read as the dashboard
 * lagging. A page's own skeleton (or, for a page with no data, the page itself)
 * is what Next prefetches and shows the moment a tab is clicked.
 */
const ROOT = path.join(process.cwd(), "src/app/(dashboard)/student");

function pageFolders(dir: string): string[] {
  const found = existsSync(path.join(dir, "page.tsx")) ? [dir] : [];
  for (const entry of readdirSync(dir)) {
    const child = path.join(dir, entry);
    if (entry === "__tests__" || entry.startsWith("_") || !statSync(child).isDirectory()) continue;
    found.push(...pageFolders(child));
  }
  return found;
}

describe("student loading boundaries", () => {
  it("finds the student pages, so an empty walk cannot pass", () => {
    expect(pageFolders(ROOT).length).toBeGreaterThan(10);
  });

  it("gives every student page its own loading.tsx", () => {
    const missing = pageFolders(ROOT)
      .filter((dir) => !existsSync(path.join(dir, "loading.tsx")))
      .map((dir) => path.relative(ROOT, dir) || "(home)");
    expect(missing).toEqual([]);
  });
});
