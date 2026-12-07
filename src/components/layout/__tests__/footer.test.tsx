import { existsSync, statSync } from "node:fs";
import path from "node:path";

import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { COUNTRY_FOOTER_LINKS } from "@/lib/country-seo/footer-links";

/**
 * The footer is on every public page. Its ~80 links prefetched as soon as they
 * scrolled into view (160-320 route requests per visitor), and its 50 flags
 * were full SVG coats of arms, 317 KB, for a 16x12 chip.
 */

const h = vi.hoisted(() => ({ links: [] as Array<{ href: string; prefetch?: boolean | null }> }));

vi.mock("next/link", () => ({
  default: ({ href, prefetch, children }: { href: string; prefetch?: boolean | null; children: ReactNode }) => {
    h.links.push({ href: String(href), prefetch });
    return <a href={String(href)}>{children}</a>;
  },
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
// A CTA with its own Link, kept prefetching on purpose.
vi.mock("../JoinAsTutorButton", () => ({ JoinAsTutorButton: () => null }));

const { Footer } = await import("../Footer");

beforeEach(() => {
  h.links = [];
});

describe("the site footer", () => {
  it("prefetches none of its links", () => {
    render(<Footer countries={COUNTRY_FOOTER_LINKS} />);

    expect(h.links.length).toBeGreaterThan(COUNTRY_FOOTER_LINKS.length + 20);
    expect(h.links.filter((link) => link.prefetch !== false)).toEqual([]);
  });

  it("draws every country flag from a small raster that exists", () => {
    const { container } = render(<Footer countries={COUNTRY_FOOTER_LINKS} />);
    const flags = [...container.querySelectorAll("img")]
      .map((img) => img.getAttribute("src") ?? "")
      .filter((src) => src.includes("/Countryflag/"));

    expect(flags).toHaveLength(COUNTRY_FOOTER_LINKS.length);
    for (const src of flags) {
      const file = path.join(process.cwd(), "public", src);
      // Missing: run `node scripts/flags/build-footer-flags.mjs` after adding a country.
      expect(existsSync(file), `${src} does not exist`).toBe(true);
      expect(statSync(file).size, `${src} is too heavy for a 16px chip`).toBeLessThan(2048);
    }
  });
});
