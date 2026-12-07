import { describe, expect, it } from "vitest";
import { resolvePageTitle } from "./page-title";

/**
 * The root layout sets `title.template = "%s | IB Gram"` (src/app/layout.tsx),
 * so a RELATIVE return gets the brand appended by Next and an ABSOLUTE return
 * suppresses the template.
 *
 * What matters is the title Google finally renders, not which of the two
 * mechanisms produced it. Two specs here previously asserted the mechanism —
 * `{ absolute: "… | IB Gram" }` — while the implementation had moved to
 * stripping a trailing brand and letting the template re-append it. Both paths
 * render the identical string, so the specs were stale rather than catching a
 * regression; they had been failing since commit e7efd04, which made the whole
 * `vitest run` red and would have blocked any deploy.
 *
 * Each case now asserts the rendered result as well, so a future change of
 * mechanism is fine and a change of OUTPUT is not.
 */

/** What Next finally renders, given the layout template. */
function rendered(title: string): string {
  const resolved = resolvePageTitle(title);
  return typeof resolved === "string" ? `${resolved} | IB Gram` : resolved.absolute;
}

describe("resolvePageTitle", () => {
  it("leaves unbranded titles for the layout template to brand", () => {
    expect(resolvePageTitle("IB Tutor in Gurgaon")).toBe("IB Tutor in Gurgaon");
    expect(rendered("IB Tutor in Gurgaon")).toBe("IB Tutor in Gurgaon | IB Gram");
  });

  it("never doubles the brand on a title that already carries it", () => {
    // The bug this exists for: 2,028 live titles reading "… | IB Gram | IB Gram".
    expect(rendered("IB Maths Tutor in Gurgaon | IB Gram")).toBe("IB Maths Tutor in Gurgaon | IB Gram");
    expect(rendered("IGCSE Tutors | IB Gram ")).toBe("IGCSE Tutors | IB Gram");
    expect(rendered("Physics Tuition | IBGram")).toBe("Physics Tuition | IB Gram");
  });

  it("suppresses the template when the brand sits mid-sentence", () => {
    // Appending here would read "… with IB Gram | IB Gram".
    const resolved = resolvePageTitle("Personalised Learning with IB Gram");
    expect(resolved).toEqual({ absolute: "Personalised Learning with IB Gram" });
  });

  it("suppresses the template when there is no room left to render it", () => {
    const long =
      "Experienced IB Diploma Mathematics Analysis and Approaches Higher Level Tutor in Gurgaon";
    const resolved = resolvePageTitle(long);
    expect(typeof resolved).toBe("object");
    expect(rendered(long).length).toBeLessThanOrEqual(72);
  });

  /**
   * Documents a real gap rather than asserting it is fine.
   *
   * page-title.ts states its own contract as "a title that no longer carries
   * its keyword ranks for nothing, which is worse than one Google cuts" — but a
   * title with no sheddable token and no second clause falls through to
   * `clipToWord`, which cuts from the right and takes the keyword with it. The
   * example below loses "Tutor in Gurgaon" entirely, so the page is left
   * competing on "Experienced IB Diploma Mathematics…".
   *
   * Asserted as-is so the behaviour is visible and this test fails the day
   * somebody improves it, at which point the expectation should be tightened
   * to require the keyword. Not changed here: picking what to drop from a title
   * is an SEO decision, not a test fix.
   */
  it("currently drops the keyword when a long title has nothing to shed", () => {
    const long =
      "Experienced IB Diploma Mathematics Analysis and Approaches Higher Level Tutor in Gurgaon";
    expect(rendered(long)).not.toMatch(/Tutor/);
  });
});
