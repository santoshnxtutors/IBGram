import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The root layout configures GA4 and Google Ads on every page. A password-reset
 * link, a console sign-in link and an invoice URL each carry a live credential,
 * and gtag would otherwise report the full URL (and, on the next page, the full
 * referrer) to anyone with access to either account. This runs the layout's own
 * inline script against those URLs and checks what gtag is configured with.
 */

const layout = readFileSync(path.join(__dirname, "..", "layout.tsx"), "utf8");
const script = layout.match(/<Script id="google-analytics"[^>]*>\s*\{`([\s\S]*?)`\}/)?.[1] ?? "";

function configs(href: string, referrer = ""): unknown[] {
  const gtag = vi.fn();
  vi.stubGlobal("gtag", gtag);
  new Function("window", "location", "document", script)({ gtag, dataLayer: [] }, new URL(href), { referrer });
  return gtag.mock.calls.filter(([command]) => command === "config").map(([, , config]) => config);
}

afterEach(() => vi.unstubAllGlobals());

describe("the analytics config in the root layout", () => {
  it("is found", () => {
    expect(script).toContain("gtag('config'");
  });

  it("reports a reset link without its token, whether in the fragment or the query", () => {
    expect(configs("https://www.ibgram.com/reset-password/#token=Tok123")).toEqual([
      { page_location: "https://www.ibgram.com/reset-password/" },
      { page_location: "https://www.ibgram.com/reset-password/" },
    ]);
  });

  it("reports nothing at all from the staff console", () => {
    expect(configs("https://www.ibgram.com/admin/people/set-password/?token=abc")).toEqual([]);
    expect(configs("https://www.ibgram.com/admin/leads/?f=ipAddress:contains:10.")).toEqual([]);
  });

  it("reports a review invitation without its token", () => {
    expect(configs("https://www.ibgram.com/review/asha-rao/?t=InviteTok_123456789012")[0]).toEqual({
      page_location: "https://www.ibgram.com/review/asha-rao/",
    });
  });

  it("reports an invoice URL without its order id, and scrubs it from the next page's referrer", () => {
    expect(configs("https://www.ibgram.com/payment/?order_id=order_PqR12stU")[0]).toEqual({ page_location: "https://www.ibgram.com/payment/" });
    expect(configs("https://www.ibgram.com/student/", "https://www.ibgram.com/payment/?order_id=order_PqR12stU")[0]).toEqual({
      page_referrer: "https://www.ibgram.com/payment/",
    });
  });

  it("leaves every other URL exactly as gtag would read it", () => {
    expect(configs("https://www.ibgram.com/tutors/?subject=maths#faq", "https://www.google.com/")).toEqual([{}, {}]);
  });
});
