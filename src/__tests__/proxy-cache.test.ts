import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { proxy } from "@/proxy";

/**
 * "/" answers a signed-in browser with a redirect and everyone else with the
 * cached homepage, from the same URL. Once a shared cache sits in front, a
 * cacheable redirect there would send every visitor to the dashboard.
 */
describe("the signed-in redirect from /", () => {
  it("can never be stored by a shared cache", async () => {
    const request = new NextRequest(new URL("/", "https://www.ibgram.com"));
    request.cookies.set("ibgram_session", "s");
    const response = await proxy(request);

    expect(response.headers.get("location")).toBe("https://www.ibgram.com/dashboard/");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});
