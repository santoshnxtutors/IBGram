// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/seo/gsc-queries.json", () => ({ default: {} }));

import { getUaeOwnerLinks, getUaeStaticParams, hasUaeContent } from "@/lib/uae-seo";

const slugs = getUaeStaticParams().map((p) => p.path.join("/"));
const hrefs = (slug: string) => getUaeOwnerLinks(slug).map((l) => l.href);

describe("UAE owner links", () => {
  it("points an area page at the emirate page for the same search, then the broader one", () => {
    expect(getUaeOwnerLinks("dubai/ib-maths-tutor-in-dubai-marina")).toEqual([
      expect.objectContaining({ href: "/uae/dubai/ib-maths-tutor/", label: "IB Maths Tutor in Dubai" }),
      expect.objectContaining({ href: "/uae/dubai/ib-tutor/" }),
    ]);
  });

  it("points a modifier page at its plain phrase, once per phrase family", () => {
    expect(hrefs("dubai/best-ib-tutor")).toEqual(["/uae/dubai/ib-tutor/", "/uae/best-ib-tutor/"]);
    expect(hrefs("dubai/ib-dp-physics-hl-tutor")).toContain("/uae/dubai/ib-physics-tutor/");
  });

  it("only links written UAE pages, never itself", () => {
    for (const slug of slugs) {
      const links = hrefs(slug);
      expect(links.length).toBeLessThanOrEqual(6);
      expect(links).not.toContain(`/uae/${slug}/`);
      for (const href of links) expect(hasUaeContent(href.replace(/^\/uae\/|\/$/g, ""))).toBe(true);
    }
  });

  it("gives the Dubai head pages a real inbound link count", () => {
    const inbound = new Map<string, number>();
    for (const slug of slugs) for (const href of hrefs(slug)) inbound.set(href, (inbound.get(href) ?? 0) + 1);
    expect(inbound.get("/uae/dubai/ib-tutor/")).toBeGreaterThan(300);
    expect(inbound.get("/uae/dubai/igcse-tutor/")).toBeGreaterThan(300);
    expect(inbound.get("/uae/dubai/ib-myp-tutor/")).toBeGreaterThan(100);
  });
});
