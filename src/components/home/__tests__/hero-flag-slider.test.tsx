import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { HeroFlagSlider } from "../HeroFlagSlider";

/**
 * React 19 preloads, in the SSR <head>, every <img> that is neither
 * loading="lazy" nor fetchPriority="low". The slider's 54 eager flags were 27
 * preloads on the homepage, competing with the LCP image.
 */
describe("the hero flag slider", () => {
  it("leaves no flag that React would preload", () => {
    const { container } = render(<HeroFlagSlider />);
    const flags = [...container.querySelectorAll("img")];

    expect(flags.length).toBeGreaterThan(27);
    const preloadable = flags.filter(
      (img) => img.getAttribute("loading") !== "lazy" && img.getAttribute("fetchpriority") !== "low",
    );
    expect(preloadable).toEqual([]);
  });

  it("loads only the first few at once; the rest as they slide into view", () => {
    const { container } = render(<HeroFlagSlider />);
    const eager = [...container.querySelectorAll("img")].filter((img) => img.getAttribute("loading") !== "lazy");

    expect(eager.length).toBeGreaterThan(0);
    expect(eager.length).toBeLessThanOrEqual(6);
  });
});
