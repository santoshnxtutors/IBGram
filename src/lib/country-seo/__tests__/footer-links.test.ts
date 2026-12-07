import { describe, expect, it } from "vitest";

import { getCountryFooterLinks } from "..";
import { COUNTRY_FOOTER_LINKS } from "../footer-links";

/**
 * The generated footer list must match the corpus it was generated from.
 *
 * `footer-links.ts` exists so the `(marketing)` layout does not import all 52
 * country modules — 4 MB of page prose, FAQs and meta descriptions — just to
 * render a list of links. That layout runs on EVERY marketing route, so
 * `/login` was compiling the whole corpus to show a footer.
 *
 * The cost of the win is a second copy of the data, and a second copy drifts:
 * somebody adds a country, its page ships, and it is silently missing from
 * every footer on the site with nothing to announce it.
 *
 * This test is what stops that. It is deliberately an EXACT comparison rather
 * than a count — a renamed country is as wrong as a missing one, and a length
 * check would pass it.
 *
 * If it fails, REGENERATE rather than hand-edit; the header of the generated
 * file says how.
 */
describe("the generated footer links", () => {
  it("match the corpus exactly", () => {
    expect([...COUNTRY_FOOTER_LINKS]).toEqual(getCountryFooterLinks());
  });

  it("carry every field the footer renders, with no blanks", () => {
    for (const link of COUNTRY_FOOTER_LINKS) {
      expect(link.slug, "a blank slug renders a link to /").toBeTruthy();
      expect(link.name, `${link.slug} has no name`).toBeTruthy();
      expect(link.flagCode, `${link.slug} has no flag`).toBeTruthy();
    }
  });

  it("has no duplicate slugs", () => {
    const slugs = COUNTRY_FOOTER_LINKS.map((link) => link.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it("is not empty, so a broken generator cannot pass as an empty footer", () => {
    expect(COUNTRY_FOOTER_LINKS.length).toBeGreaterThan(40);
  });
});
