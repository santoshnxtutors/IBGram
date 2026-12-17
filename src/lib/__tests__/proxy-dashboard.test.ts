import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { PATHNAME_HEADER } from "@/lib/return-to";
import { TUTOR_SECTIONS, config, proxy } from "@/proxy";

/**
 * The proxy hands the dashboard layout its URL, so a signed-out visitor is
 * sent to /login/?returnTo=<where they were> and comes back there.
 *
 * Two ways this goes wrong, both silent:
 *
 *   1. The proxy never sets the header. That is how it shipped: the layout
 *      read `x-pathname`, nothing wrote it, and every deep link resumed on the
 *      dashboard home. Nothing errored.
 *   2. It sets it on PUBLIC pages. `/tutor/<slug>/` is the public tutor
 *      profile, one of thousands of SEO pages, and the proxy is kept off those
 *      deliberately. Matching `/tutor/*` wholesale would put it on all of them.
 *
 * Next.js passes overridden request headers on as `x-middleware-request-<name>`,
 * which is what these read.
 */

const forwarded = async (url: string) =>
  (await proxy(new NextRequest(new URL(url, "https://www.ibgram.com")))).headers.get(`x-middleware-request-${PATHNAME_HEADER}`);

describe("which requests carry their path to the layout", () => {
  it.each([
    ["/student/payments/?child=c-1", "/student/payments/?child=c-1"],
    ["/student/", "/student/"],
    ["/tutor/", "/tutor/"],
    ["/tutor/messages/?thread=t-1", "/tutor/messages/?thread=t-1"],
    ["/studio/sess-1/", "/studio/sess-1/"],
  ])("%s keeps its path and query", async (url, expected) => {
    expect(await forwarded(url)).toBe(expected);
  });

  it.each(["/tutor/aarav-sharma/", "/", "/ib-tutors/delhi/"])("%s does not — it is a public page", async (url) => {
    expect(await forwarded(url)).toBeNull();
  });
});

describe("the home page for a signed-in user", () => {
  const signedIn = (url: string) => {
    const request = new NextRequest(new URL(url, "https://www.ibgram.com"));
    request.cookies.set("ibgram_session", "s");
    return proxy(request);
  };

  it("sends them to their dashboard", async () => {
    expect((await signedIn("/")).headers.get("location")).toBe("https://www.ibgram.com/dashboard/");
  });

  it("lets the dashboards' \"Back to the site\" through, instead of bouncing it back", async () => {
    expect((await signedIn("/?site=1")).headers.get("location")).toBeNull();
  });
});

describe("the tutor sections are listed once, honestly", () => {
  const sections = TUTOR_SECTIONS.split("|");

  it("names every folder in the tutor dashboard", () => {
    // A new dashboard section that is not listed still works — but a
    // signed-out tutor following a link to it lands on the dashboard home.
    const dir = path.join(process.cwd(), "src", "app", "(dashboard)", "tutor");
    const onDisk = readdirSync(dir).filter(
      (name) => !name.startsWith("_") && statSync(path.join(dir, name)).isDirectory(),
    );
    expect(onDisk.filter((name) => !sections.includes(name))).toEqual([]);
  });

  it("matches the literal list in the matcher, which Next requires to be static", () => {
    const tutorMatcher = config.matcher.find((m) => m.startsWith("/tutor/:section("));
    expect(tutorMatcher, "the tutor section matcher is missing").toBeDefined();
    const listed = tutorMatcher!.slice("/tutor/:section(".length, tutorMatcher!.indexOf(")"));
    expect(listed).toBe(TUTOR_SECTIONS);
  });

  it("keeps the proxy's own comment true: no wholesale /tutor/* matcher", () => {
    expect(config.matcher).not.toContain("/tutor/:path*");
    const source = readFileSync(path.join(process.cwd(), "src", "proxy.ts"), "utf8");
    expect(source).toContain("TUTOR_SECTIONS");
  });
});
