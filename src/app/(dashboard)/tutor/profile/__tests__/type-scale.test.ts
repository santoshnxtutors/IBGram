/**
 * The section headings on the tutor profile form get the size they ask for.
 *
 * A bare CSS variable inside a `text-` arbitrary value is ambiguous to
 * Tailwind 4: that utility sets either colour or font-size, a variable's value
 * is unknown when the stylesheet is built, and Tailwind settles the tie as
 * colour. So the Section heading's large size token and the step badge's
 * extra-small one both compiled to `color:` declarations, which the inline
 * style on the same elements then overrode. Neither class did anything, every
 * heading on the form sat at the surface's 14px body size, and nothing anywhere
 * reported a problem, which is how it shipped.
 *
 * The `length:` hint names the property. The colour tokens on this page stay
 * bare on purpose: colour is the right reading for them, and the currency
 * picker's classes rely on it.
 *
 * This reaches no further than this page. The same bare form is in many other
 * files, and resizing those is a visible design change that wants a person's
 * eye first, not a test's.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const RAW = readFileSync(path.join(__dirname, "..", "page.tsx"), "utf8");
// Comments stripped, so prose that names the pattern does not trip it.
const CODE = RAW.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("the tutor profile form's type scale", () => {
  it("names the property wherever it uses a size token", () => {
    const sizes = [...CODE.matchAll(/text-\[([^\]]*--ac-text-[^\]]*)\]/g)].map((m) => m[1]);
    // The Section heading and its step badge are two of them; fewer means the
    // pattern stopped matching the file, and the loop below would prove nothing.
    expect(sizes.length).toBeGreaterThanOrEqual(2);
    for (const value of sizes) {
      expect(value, "a size token without the length hint compiles to a colour").toMatch(/^length:/);
    }
  });
});
