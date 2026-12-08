import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { ticketCookiePaths } from "../impersonation-ticket";

/**
 * What a view-as ticket can reach, pinned.
 *
 * The write guard judges a request by its headers, because `getServerUser()`
 * is not handed the request: a server action is recognised by the headers Next
 * itself dispatches on, and anything else is a write only if it has a body.
 * That is sound for pages and actions. It is NOT sound for a route handler
 * that changes something on a bodyless POST or DELETE — so the ticket's cookie
 * is kept off /api altogether, and the route handlers left under its paths are
 * listed here. Adding one fails this test until someone has checked that its
 * mutating handlers cannot act without a body.
 */

const APP = path.join(process.cwd(), "src/app");

/** Reviewed: POST reads `request.formData()` and refuses without a file, so it always has a body. */
const REVIEWED = ["/tutor/homework/files"];

function routeUrls(dir: string, segments: string[] = [], out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      // Route groups and private folders do not appear in the URL.
      const routed = !/^\(.*\)$/.test(entry.name) && !entry.name.startsWith("_");
      if (entry.name.startsWith("_") || entry.name === "__tests__") continue;
      routeUrls(full, routed ? [...segments, entry.name] : segments, out);
    } else if (entry.name === "route.ts") {
      out.push(`/${segments.join("/")}`);
    }
  }
  return out;
}

const ticketPaths = [...new Set([...ticketCookiePaths("student"), ...ticketCookiePaths("tutor")])].filter(
  (prefix) => prefix !== "/admin", // console routes authenticate staff, never getServerUser
);

describe("route handlers a view-as ticket reaches", () => {
  const reached = routeUrls(APP).filter((url) =>
    ticketPaths.some((prefix) => url === prefix || url.startsWith(`${prefix}/`)),
  );

  it("finds route handlers at all (guards against a broken walker passing silently)", () => {
    expect(routeUrls(APP).length).toBeGreaterThan(40);
  });

  it("is exactly the reviewed list", () => {
    expect(reached.sort()).toEqual([...REVIEWED].sort());
  });

  it("the reviewed upload route still needs a body to do anything", () => {
    const src = readFileSync(path.join(APP, "(dashboard)/tutor/homework/files/route.ts"), "utf8");
    expect(src).toMatch(/export async function POST/);
    expect(src).toMatch(/request\.formData\(\)/);
    expect(src).not.toMatch(/export async function (PUT|PATCH|DELETE)/);
  });
});
