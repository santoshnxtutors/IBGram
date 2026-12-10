import { readFileSync } from "node:fs";
import path from "node:path";

import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import AdminNotFound from "../not-found";

/**
 * The console's 404 is also what a refusal looks like, so it must say the same
 * thing either way and render for a signed-out request: no session, no
 * redirect. Rendered here with nothing mocked, outside any request, which is
 * the strongest form of "needs nothing".
 */

describe("the admin not-found page", () => {
  it("says the page is missing or not theirs, and where to go", () => {
    const element = AdminNotFound();
    // Synchronous: an async not-found would be one waiting on a lookup.
    expect(element).not.toBeInstanceOf(Promise);

    const doc = new DOMParser().parseFromString(renderToString(element), "text/html");
    expect(doc.querySelector("h1")?.textContent).toBe("This page doesn't exist, or you don't have access to it.");
    expect(doc.body.textContent).toContain("If you need it, ask your manager or a Super Admin.");
    expect([...doc.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/admin/dashboard"]);
  });

  it("reads no session and calls nothing that redirects", () => {
    const source = readFileSync(path.join(process.cwd(), "src/app/admin/not-found.tsx"), "utf8");
    const imports = [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]);
    expect(imports).toEqual(["next/link"]);
  });
});
