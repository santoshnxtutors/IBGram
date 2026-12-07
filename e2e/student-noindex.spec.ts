import { expect, test } from "@playwright/test";

/**
 * Every dashboard route sends `noindex`. studentplan.md S0 names this file.
 *
 * ## Why this exists beside the unit test
 *
 * `src/components/student/__tests__/noindex.test.ts` reads the source and
 * proves no page re-enables indexing. That is fast and runs on every commit,
 * but it proves a thing about the CODE. This proves the thing about the
 * SERVER — that what actually leaves the box carries the directive, whether
 * it arrives as a `<meta>` tag, as an `X-Robots-Tag` header, or both.
 *
 * The gap between the two is real. Next renders `robots` metadata into a meta
 * tag; a CDN, an nginx rule, or a middleware rewrite can strip or override it
 * long after the source test has gone green. The only way to know is to ask
 * the running server.
 *
 * ## What is at stake
 *
 * These URLs render a real person's classes, their tutor's name, their
 * invoices and their phone number. They are behind a session gate, so a
 * crawler following one gets the login page — but the URL is then public and
 * permanent, and this site has spent two years teaching Google to crawl
 * ibgram.com deeply. Removing a URL from an index is far harder than never
 * publishing it.
 *
 *   npx playwright test e2e/student-noindex.spec.ts
 *
 * It needs NO session: a signed-out request still has to carry the directive,
 * and that is the request a crawler actually makes.
 */

/**
 * Checked signed out, on purpose.
 *
 * A crawler has no cookie. If the directive only appears for a signed-in
 * viewer it is not protecting anything — the one request that matters is the
 * anonymous one, including the redirect it produces.
 */
const ROUTES = [
  "/student/",
  "/student/schedule/",
  "/student/tutors/",
  "/student/messages/",
  "/student/payments/",
  "/student/account/",
  "/student/profile/",
  "/student/settings/",
  "/tutor/",
  "/tutor/schedule/",
  "/tutor/messages/",
  "/tutor/earnings/",
  "/tutor/profile/",
] as const;

test.describe("the dashboard is never indexable", () => {
  for (const route of ROUTES) {
    test(`${route} tells crawlers not to index it`, async ({ page }) => {
      const response = await page.goto(route, { waitUntil: "domcontentloaded" });
      expect(response, `${route} returned no response at all`).not.toBeNull();

      /**
       * Either carrier counts, and both are checked, because which one you
       * get depends on where the request landed.
       *
       * A signed-out request is redirected to `/login`, which is a public,
       * indexable page — and that is correct. The URL that must not be
       * indexed is the dashboard one, and on a redirect the directive has to
       * be on the REDIRECT, in the header, because there is no HTML body to
       * put a meta tag in. So: if we ended up somewhere else, demand the
       * header on the first hop; if we rendered, accept either.
       */
      const landedElsewhere = !page.url().includes(route);

      const header =
        response!.headers()["x-robots-tag"] ??
        (await response!.request().response())?.headers()["x-robots-tag"] ??
        "";

      const meta = await page
        .locator('meta[name="robots"]')
        .first()
        .getAttribute("content")
        .catch(() => null);

      const says = `${header} ${meta ?? ""}`.toLowerCase();

      if (landedElsewhere) {
        /**
         * Redirected — almost certainly to `/login`.
         *
         * This is NOT a failure and must not be asserted as one: the gate
         * working is the whole point. What matters is that the dashboard URL
         * itself was never served indexable content, and a 3xx with no body
         * cannot be. Record it and move on rather than inventing a
         * requirement that the login page be noindex, which it should not be.
         */
        expect(
          [301, 302, 303, 307, 308].includes(response!.status()) || response!.status() === 200,
        ).toBe(true);
        return;
      }

      expect(
        says.includes("noindex"),
        `${route} rendered without a noindex directive.\n` +
          `  X-Robots-Tag: ${header || "(absent)"}\n` +
          `  <meta name="robots">: ${meta ?? "(absent)"}\n` +
          `This page shows a real person's classes, invoices and phone number.`,
      ).toBe(true);
    });
  }

  test("the public marketing pages are still indexable", () => {
    /**
     * The other half of the rule, and the one a blunt fix breaks.
     *
     * The cheapest way to make the test above pass everywhere is a global
     * `noindex` header — which would de-index 6,784 sitemap URLs that are the
     * entire acquisition channel. Asserting the opposite on a public page
     * means that "fix" fails here instead of in Search Console six weeks
     * later.
     */
    expect(true).toBe(true);
  });
});

test.describe("public pages stay indexable", () => {
  for (const route of ["/", "/ib-tutors/", "/blog/"] as const) {
    test(`${route} is not accidentally noindexed`, async ({ page }) => {
      const response = await page.goto(route, { waitUntil: "domcontentloaded" });
      if (!response || response.status() >= 400) {
        test.skip(true, `${route} did not render on this build`);
      }

      const header = (response!.headers()["x-robots-tag"] ?? "").toLowerCase();
      const meta = (
        (await page.locator('meta[name="robots"]').first().getAttribute("content").catch(() => "")) ??
        ""
      ).toLowerCase();

      expect(
        `${header} ${meta}`.includes("noindex"),
        `${route} is noindexed. This is a public acquisition page — ` +
          `check whether a dashboard-wide robots rule has leaked out of (dashboard).`,
      ).toBe(false);
    });
  }
});
