import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Powers } from "../Powers";

const shown = (text: string) => renderToStaticMarkup(<Powers text={text} />).replace(/ class="[^"]*"/g, "");

describe("Powers", () => {
  it("raises and lowers what follows ^ and _", () => {
    expect(shown("numbers as a × 10^k with 1 ≤ a")).toBe("numbers as a × 10<sup>k</sup> with 1 ≤ a");
    expect(shown("Switching between a^x = b and x = log_a b")).toBe("Switching between a<sup>x</sup> = b and x = log<sub>a</sub> b");
    expect(shown("Derivatives of e^x sin x, 1/cos^2 x")).toBe("Derivatives of e<sup>x</sup> sin x, 1/cos<sup>2</sup> x");
  });

  it("drops the brackets round a longer power, and keeps the others", () => {
    expect(shown("Writing a^x as e^(x ln a)")).toBe("Writing a<sup>x</sup> as e<sup>x ln a</sup>");
    expect(shown("f(f^(-1)(x)) = x")).toBe("f(f<sup>−1</sup>(x)) = x");
    expect(shown("f(f^-1(x)) = x")).toBe("f(f<sup>−1</sup>(x)) = x");
    expect(shown("Expanding (1 + x)^n for negative n")).toBe("Expanding (1 + x)<sup>n</sup> for negative n");
    expect(shown("re^(iθ)")).toBe("re<sup>iθ</sup>");
  });

  it("leaves ordinary titles alone", () => {
    expect(shown("Straight lines (y = mx + c)")).toBe("Straight lines (y = mx + c)");
  });
});
