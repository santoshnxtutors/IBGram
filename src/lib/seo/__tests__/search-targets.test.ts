import { describe, expect, it } from "vitest";
import data from "../search-targets.json";
import { searchH1, searchTarget, seeAlsoLinks } from "../search-targets";
import { withGscKeywords } from "../gsc-keywords";

const targets = Object.entries(data as Record<string, { t?: string; d?: string; h?: string; l?: string[][] }>).filter(([k]) => !k.startsWith("_"));

describe("search-targets.json", () => {
  it("keys and link targets are site paths with a trailing slash", () => {
    for (const [path, t] of targets) {
      expect(path).toMatch(/^\/(.*\/)?$/);
      for (const [href, label] of t.l ?? []) {
        expect(href).toMatch(/^\/(.*\/)?$/);
        expect(label.length).toBeGreaterThan(2);
        expect(href).not.toBe(path);
      }
    }
  });

  it("snippets fit the search result", () => {
    for (const [path, t] of targets) {
      if (t.t) expect(t.t.length, path).toBeLessThanOrEqual(60);
      if (t.d) expect(t.d.length, path).toBeLessThanOrEqual(160);
      if (t.h) expect(t.h.length, path).toBeLessThanOrEqual(80);
    }
  });

  it("never sends a page abroad to an Indian home-tuition page", () => {
    for (const [path, t] of targets) {
      if (/gurgaon|gurugram|mumbai/.test(path)) continue;
      for (const [href] of t.l ?? []) expect(href, path).not.toMatch(/gurgaon|gurugram|mumbai/);
    }
  });
});

describe("search target helpers", () => {
  const [path, target] = targets.find(([, t]) => t.t && t.d && t.h && t.l?.length)!;

  it("replaces title and description, whole title tag", () => {
    const meta = withGscKeywords({ title: "Old", description: "Old", alternates: { canonical: `https://www.ibgram.com${path}` }, openGraph: { title: "Old" } });
    expect(meta.title).toEqual({ absolute: target.t });
    expect(meta.description).toBe(target.d);
    expect(meta.openGraph?.title).toBe(target.t);
  });

  it("leaves pages without a target untouched", () => {
    const meta = { title: "Keep", alternates: { canonical: "https://www.ibgram.com/no-such-page-xyz/" } };
    expect(withGscKeywords(meta)).toEqual(meta);
    expect(searchH1("/no-such-page-xyz/", "Keep")).toBe("Keep");
  });

  it("H1 and links resolve from absolute URLs too", () => {
    expect(searchH1(`https://www.ibgram.com${path}`, "x")).toBe(target.h);
    expect(searchTarget(path)).toBe(target);
  });

  it("see-also keeps route links first, drops self and duplicates", () => {
    const [firstHref, firstLabel] = target.l![0];
    const links = seeAlsoLinks(path, [{ href: path, label: "self" }, { href: "/route-link/", label: "Route" }, { href: firstHref, label: "dupe" }]);
    expect(links[0]).toEqual({ href: "/route-link/", label: "Route" });
    expect(links.find((l) => l.href === path)).toBeUndefined();
    expect(links.filter((l) => l.href === firstHref)).toEqual([{ href: firstHref, label: "dupe" }]);
    expect(firstLabel.length).toBeGreaterThan(0);
  });
});
