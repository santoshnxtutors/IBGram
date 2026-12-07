import { afterEach, describe, expect, it, vi } from "vitest";

import { prerenderSlice } from "../prerender";

const all = [{ slug: "a" }, { slug: "b" }, { slug: "c" }];

afterEach(() => vi.unstubAllEnvs());

describe("prerenderSlice", () => {
  it("returns every page when no limit is set", () => {
    vi.stubEnv("SEO_PRERENDER_LIMIT", "");
    expect(prerenderSlice(all)).toEqual(all);
  });

  it("keeps the first N pages when a limit is set", () => {
    vi.stubEnv("SEO_PRERENDER_LIMIT", "2");
    expect(prerenderSlice(all)).toEqual([{ slug: "a" }, { slug: "b" }]);
  });

  it("ignores a limit that is not a positive number", () => {
    vi.stubEnv("SEO_PRERENDER_LIMIT", "nope");
    expect(prerenderSlice(all)).toHaveLength(3);
    vi.stubEnv("SEO_PRERENDER_LIMIT", "0");
    expect(prerenderSlice(all)).toHaveLength(3);
  });
});
