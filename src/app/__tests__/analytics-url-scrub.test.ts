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

/** Runs the script as a page load at `href`, with a history whose moves are recorded. */
function boot(href: string, referrer = "") {
  const gtag = vi.fn();
  vi.stubGlobal("gtag", gtag);
  const win: Record<string, unknown> = { gtag, dataLayer: [] };
  const moves: unknown[][] = [];
  const history = {
    pushState: (...args: unknown[]) => moves.push(args),
    replaceState: (...args: unknown[]) => moves.push(args),
  };
  new Function("window", "location", "document", "history", script)(win, new URL(href), { referrer }, history);
  return { gtag, win, history, moves };
}

function configs(href: string, referrer = ""): unknown[] {
  return boot(href, referrer)
    .gtag.mock.calls.filter(([command]) => command === "config")
    .map(([, , config]) => config);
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
    expect(configs("https://www.ibgram.com/tutors/", "https://www.ibgram.com/payment/?order_id=order_PqR12stU")[0]).toEqual({
      page_referrer: "https://www.ibgram.com/payment/",
    });
  });

  it("reports nothing where a child signs in or sits a lesson, nor from a family link", () => {
    for (const href of [
      "https://www.ibgram.com/student/payments/invoices/inv_1/",
      "https://www.ibgram.com/parent/",
      "https://www.ibgram.com/studio/sess_1/",
      "https://www.ibgram.com/family/consent/LiveConsentToken123/",
      "https://www.ibgram.com/family/accept/LiveInviteToken123/",
    ]) {
      expect(configs(href), href).toEqual([]);
    }
  });

  it("takes a family link's token out of the next page's referrer", () => {
    expect(configs("https://www.ibgram.com/", "https://www.ibgram.com/family/consent/LiveConsentToken123/")[0]).toEqual({
      page_referrer: "https://www.ibgram.com/family/consent/",
    });
  });

  it("still measures public pages that merely start with the same letters", () => {
    expect(configs("https://www.ibgram.com/students-guide/")).toEqual([{}, {}]);
  });

  it("leaves every other URL exactly as gtag would read it", () => {
    expect(configs("https://www.ibgram.com/tutors/?subject=maths#faq", "https://www.google.com/")).toEqual([{}, {}]);
  });

  it("switches both tags off before a public page moves into a child's area without a reload", () => {
    // A signed-in student following the dashboard link on /payment/: the
    // router moves with pushState, the tags stay loaded, and GA4 would count
    // the history change as a page view of /student/.
    const { win, history, moves } = boot("https://www.ibgram.com/payment/");
    history.pushState({}, "", "/student/");
    expect(win["ga-disable-G-G9S40JW4JJ"]).toBe(true);
    expect(win["ga-disable-AW-18496960940"]).toBe(true);
    expect(moves).toHaveLength(1);
  });

  it("leaves them on between public pages, and never stops a move", () => {
    const { win, history, moves } = boot("https://www.ibgram.com/payment/");
    history.pushState({}, "", "/students-guide/");
    history.replaceState({}, "");
    history.replaceState({}, "", "http://[not a url");
    expect(win["ga-disable-G-G9S40JW4JJ"]).toBeUndefined();
    expect(moves).toHaveLength(3);
  });
});
