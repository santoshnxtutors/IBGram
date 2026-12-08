// @vitest-environment node
import { createRequire } from "node:module";

import { afterEach, describe, expect, it, vi } from "vitest";

import { gurgaonSeoExpansionMeta } from "@/lib/gurgaon-seo/pages-data-expansion";
import nextConfig from "../../next.config";

const require = createRequire(import.meta.url);
const { getPathMatch } = require("next/dist/shared/lib/router/utils/path-match") as {
  getPathMatch: (source: string, options: { strict: boolean; removeUnnamedParams: boolean }) => (path: string) => false | Record<string, string>;
};
const { tryToParsePath } = require("next/dist/lib/try-to-parse-path") as {
  tryToParsePath: (source: string) => { regexStr?: string; error?: boolean };
};

afterEach(() => {
  vi.unstubAllEnvs();
});

async function csp(): Promise<string> {
  const rules = await nextConfig.headers!();
  const site = rules.find((rule) => rule.source === "/(.*)");
  return site?.headers.find((header) => header.key === "Content-Security-Policy")?.value ?? "";
}

const directive = (policy: string, name: string) =>
  policy
    .split(";")
    .map((part) => part.trim().split(/\s+/))
    .find(([key]) => key === name)
    ?.slice(1) ?? [];

describe("the Content-Security-Policy", () => {
  it.each(["production", "development"])("lets the Turnstile widget load (%s)", async (env) => {
    // Without it the widget never renders, signup sends no token, and with
    // TURNSTILE_SECRET_KEY set the backend rejects every signup.
    vi.stubEnv("NODE_ENV", env);
    const policy = await csp();

    expect(directive(policy, "script-src")).toContain("https://challenges.cloudflare.com");
    expect(directive(policy, "frame-src").some((source) => source === "https:" || source === "https://challenges.cloudflare.com")).toBe(true);
  });

  it.each(["production", "development"])("refuses inline event-handler attributes, and keeps what Next and Excalidraw run on (%s)", async (env) => {
    vi.stubEnv("NODE_ENV", env);
    const policy = await csp();

    // `<img onerror=...>`, the usual HTML-injection payload, no longer runs.
    expect(directive(policy, "script-src-attr")).toEqual(["'none'"]);
    // Next's bootstrap is inline; Excalidraw's font subsetting calls Function().
    expect(directive(policy, "script-src")).toEqual(expect.arrayContaining(["'unsafe-inline'", "'unsafe-eval'"]));
  });
});

describe("cache safety behind a CDN that ignores Vary", () => {
  it("serves optimized images in one format", () => {
    expect(nextConfig.images?.formats).toEqual(["image/webp"]);
  });

  it("answers RSC requests only at their _rsc URL", () => {
    expect(nextConfig.experimental?.validateRSCRequestHeaders).toBe(true);
  });
});

describe("the Gurgaon locality redirects", () => {
  it("send every moved slug to /gurgaon/<slug>/ from a handful of rules Next accepts", async () => {
    const redirects = await nextConfig.redirects!();
    const locality = redirects.filter((rule) => rule.destination === "/gurgaon/:slug/");

    // Every redirect is tested on every request; these were 500 rules.
    expect(locality.length).toBeGreaterThan(0);
    expect(locality.length).toBeLessThanOrEqual(10);
    for (const rule of locality) {
      expect(tryToParsePath(rule.source).regexStr?.length ?? Infinity).toBeLessThan(4096);
    }

    const matchers = locality.map((rule) => getPathMatch(rule.source, { strict: true, removeUnnamedParams: true }));
    for (const { slug } of gurgaonSeoExpansionMeta) {
      expect(matchers.map((match) => match(`/${slug}/`)).find(Boolean), slug).toEqual({ slug });
    }
    for (const path of ["/gurgaon/", `/gurgaon/${gurgaonSeoExpansionMeta[0].slug}/`, "/uae/dubai/", "/_next/static/chunks/main.js"]) {
      expect(matchers.some((match) => match(path)), path).toBe(false);
    }
  });
});
