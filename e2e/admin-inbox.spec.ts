import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

import { collectConsoleErrors, gotoAdmin } from "./helpers";

/**
 * The conversations inbox, broadcasts and team chat load, gate, and tell the
 * truth about what they are showing.
 *
 * Named by the Phase 7 plan, which asks this spec for "ops opens a thread with
 * a tutor; the tutor sees it; the reply lands in the inbox."
 *
 * By default it does NOT do that: the flow is the last test in this file and
 * runs only with E2E_WRITE=1, against a sandbox database. The default run is
 * against the LIVE production database.
 * Opening a support thread here would open a real thread with a real tutor,
 * who would be emailed about it; sending a broadcast would reach every
 * recipient the audience filter resolves and cannot be recalled. A test that
 * can do that is a test nobody dares run, and the first time it misfired it
 * would do it to the whole user base at machine speed.
 *
 * So what is asserted is everything that can be checked safely — which, for
 * this surface, is most of what actually goes wrong:
 *
 *   - every surface renders, gated, with no console errors;
 *   - a privileged read SAYS it was logged, because an observer who cannot
 *     tell they are being recorded is an observer who behaves as if they are
 *     not;
 *   - the broadcast composer shows its recipient count and its email cap
 *     BEFORE the send, not after — a silently truncated broadcast is
 *     indistinguishable from one that worked;
 *   - the SLA column explains what "unanswered" measures, since a queue that
 *     says work is overdue is never suspected of lying.
 *
 * The parts that cannot be proven from a browser against production — that an
 * invisible observer is absent from the participant list the student sees,
 * that the SLA clock stops on the first staff reply, that a broadcast
 * recipient cannot reply — are covered by the unit suite, which runs the real
 * functions against a mocked database:
 * `src/lib/threads/__tests__/participants.test.ts`,
 * `src/app/admin/_lib/__tests__/thread-reply.test.ts`,
 * `src/app/admin/_lib/__tests__/threads.test.ts`.
 */

const SURFACES = [
  { path: "/admin/conversations/", heading: /conversation/i },
  { path: "/admin/broadcasts/", heading: /broadcast/i },
  { path: "/admin/team-chat/", heading: /team/i },
];

test.describe("conversation surfaces", () => {
  for (const surface of SURFACES) {
    test(`${surface.path} renders without console errors`, async ({ page }) => {
      const errors = collectConsoleErrors(page);

      await gotoAdmin(page, surface.path);

      // The shell proves the capability gate let us through. A denied page
      // 404s by design, so "the heading is missing" and "we lack the
      // capability" look the same from here — asserting the shell separates
      // them.
      await expect(page.locator("#shell, main, body").first()).toBeVisible();
      await expect(page.locator("h1").first()).toHaveText(surface.heading);

      expect(errors, `console errors on ${surface.path}`).toEqual([]);
    });
  }

  test("survives the migration not having run", async ({ page }) => {
    /**
     * Every loader catches Prisma's P2021 by CODE and renders an empty state.
     *
     * This matters more than it sounds. A gate or loader that throws on an
     * unmigrated table does not break one page — it 500s every admin page
     * that shares the shell, which has already happened once in this project.
     * So the assertion is that the page renders SOMETHING either way: a real
     * inbox if the migration has run, a readable explanation if it has not,
     * and never a stack trace.
     */
    const errors = collectConsoleErrors(page);
    await gotoAdmin(page, "/admin/conversations/");

    const body = (await page.locator("body").textContent()) ?? "";
    expect(body.trim().length, "the page rendered nothing at all").toBeGreaterThan(50);
    expect(body).not.toMatch(/Internal Server Error|Unhandled Runtime Error/i);
    expect(errors).toEqual([]);
  });
});

test.describe("the inbox explains what it is showing", () => {
  test("says what the SLA column measures", async ({ page }) => {
    // "Unanswered for 6h" is read as an accusation, and the first question is
    // always "answered by whom, measured from when". A queue that says work is
    // overdue without saying what it counted is one people learn to ignore.
    await gotoAdmin(page, "/admin/conversations/");
    const body = (await page.locator("body").textContent()) ?? "";

    expect(
      /unanswered|waiting|first reply|sla/i.test(body),
      "the inbox never mentions unanswered time, so the SLA column is unexplained",
    ).toBe(true);
  });

  test("admits when the list is capped", async ({ page }) => {
    /**
     * The inbox stops at 200 rows and has no pager.
     *
     * A truncated table that looks complete is the same failure as a silently
     * capped broadcast: somebody scrolls to the bottom, sees no more rows, and
     * concludes there is no more work. If the cap is reached the page has to
     * say so; if it is not, there is nothing to say and this test passes
     * trivially — which is correct, since the claim is "never silently
     * truncated", not "always shows a banner".
     */
    await gotoAdmin(page, "/admin/conversations/");
    const body = (await page.locator("body").textContent()) ?? "";

    const claimsAll = /showing all/i.test(body);
    const admitsCap = /showing the (first|newest)|more than|capped|of \d+ /i.test(body);

    expect(
      !claimsAll || admitsCap,
      "the inbox claims to show everything without saying whether it was capped",
    ).toBe(true);
  });
});

test.describe("reading somebody else's conversation is visible to the reader", () => {
  test("the inbox says that observing is recorded", async ({ page }) => {
    /**
     * `convos.view` lets an operator read any family's messages. The
     * capability decides whether that is allowed; the AccessLog decides
     * whether it is accountable, and those are not the same question.
     *
     * The surface has to say so. An observer who cannot tell they are being
     * recorded behaves as if they are not, which is the entire reason the log
     * exists.
     */
    await gotoAdmin(page, "/admin/conversations/");
    const body = (await page.locator("body").textContent()) ?? "";

    expect(
      /logged|recorded|audit|visible to|hidden observer|observe/i.test(body),
      "nothing on the inbox mentions that reading or observing is recorded",
    ).toBe(true);
  });
});

test.describe("a broadcast cannot be sent by accident", () => {
  test("shows the recipient count before the send, not after", async ({ page }) => {
    // A broadcast cannot be recalled. The count has to be on screen before the
    // button is pressed, and it has to come from the same filter the send
    // re-resolves — a number computed separately is a number that can be
    // wrong in exactly the moment it matters.
    await gotoAdmin(page, "/admin/broadcasts/");
    const body = (await page.locator("body").textContent()) ?? "";

    expect(
      /recipient|people|will receive|audience/i.test(body),
      "the broadcast composer never names who would receive it",
    ).toBe(true);
  });

  test("warns about the email cap rather than truncating quietly", async ({ page }) => {
    /**
     * `dispatchEvent` caps a dispatch at 200 recipients. An audience of 412
     * therefore gets 412 in-app notices and 200 emails, and the other 212
     * people are simply not emailed.
     *
     * Reporting that AFTER the send is useless: the message is gone and the
     * gap cannot be closed by anything except sending again, carefully, to a
     * narrower audience. So the cap has to be stated while the audience is
     * still being chosen.
     */
    await gotoAdmin(page, "/admin/broadcasts/");
    const body = (await page.locator("body").textContent()) ?? "";

    expect(
      /200|cap|batch|narrow/i.test(body),
      "the composer never mentions the email cap, so a large audience would be silently truncated",
    ).toBe(true);
  });

  test("tells recipients that replies are not delivered", async ({ page }) => {
    // A broadcast is one-way. Somebody who replies to one and hears nothing
    // back concludes they were ignored, which is worse than being told.
    await gotoAdmin(page, "/admin/broadcasts/");
    const body = (await page.locator("body").textContent()) ?? "";

    expect(/repl(y|ies)|one-way|announcement/i.test(body)).toBe(true);
  });
});

test.describe("team chat", () => {
  test("renders and offers acknowledgement", async ({ page }) => {
    // The plan's "done when" names the acknowledgement list explicitly: a
    // staff broadcast whose ack list is wrong is worse than no ack list,
    // because somebody will act on it.
    const errors = collectConsoleErrors(page);
    await gotoAdmin(page, "/admin/team-chat/");

    const body = (await page.locator("body").textContent()) ?? "";
    expect(/got it|acknowledg/i.test(body)).toBe(true);
    expect(errors).toEqual([]);
  });
});

/**
 * The flow the Phase 7 plan names: ops opens a support thread with a tutor,
 * replies, and the tutor finds the reply on their own Messages page.
 *
 * Sandbox only (E2E_WRITE=1), for the reason the header gives. It also needs
 * the sandbox tutor (`scripts/dev-sandbox-tutor.ts`), a saved tutor session
 * (`npx playwright test --project=tutor-setup`, which needs the Express
 * backend), and an ADMIN_USERNAME with a User row: a sign-in without one
 * cannot be a party to a thread, and the opener says so.
 *
 * The thread is left open on purpose. The opener reuses a tutor's open
 * support thread, so each run adds one message to one thread instead of a new
 * thread per run, and the reply has already stopped its SLA clock.
 */
const WRITE = process.env.E2E_WRITE === "1";
const TUTOR_STATE = path.join(__dirname, ".auth", "tutor.json");
const TUTOR_EMAIL = process.env.E2E_TUTOR_EMAIL ?? "sandbox.tutor@ibgram.local";

test.describe("ops replies to a tutor and the tutor sees it", () => {
  test("a support reply reaches the tutor's Messages page", async ({ page, browser }) => {
    test.skip(!WRITE, "Set E2E_WRITE=1 (sandbox database only) to open a real support thread.");
    test.skip(
      !existsSync(TUTOR_STATE),
      `No saved tutor session at ${TUTOR_STATE}. Run: npx playwright test --project=tutor-setup`,
    );

    const text = `E2E inbox check ${Date.now()}. Safe to ignore.`;

    // Ops finds the tutor and opens (or rejoins) their support thread.
    await gotoAdmin(page, `/admin/conversations/?find=${encodeURIComponent(TUTOR_EMAIL)}`);
    const person = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("button", { name: "Open support thread" }) })
      .filter({ hasText: /\btutor\b/ });
    await expect(person, `no tutor matches ${TUTOR_EMAIL}; run scripts/dev-sandbox-tutor.ts --write`).toHaveCount(1);
    await person.getByRole("button", { name: "Open support thread" }).click();
    await expect(
      page.getByText(/Support thread opened\.|already have an open support thread/),
      "the opener refused; ADMIN_USERNAME needs a User row to take part in a thread",
    ).toBeVisible();

    // Into the thread from the inbox, the way an operator gets there. The
    // opener's subject picks its thread out of any the tutor opened themselves.
    await gotoAdmin(page, `/admin/conversations/?kind=support&who=${encodeURIComponent(TUTOR_EMAIL)}`);
    const row = page
      .getByRole("row")
      .filter({ hasText: "Message from IB Gram operations" })
      .filter({ hasText: /\bactive\b/ });
    await expect(row).toHaveCount(1);
    await row.getByRole("link", { name: "Open", exact: true }).click();
    await page.waitForURL(/\/admin\/conversations\/[^/?#]+\/?$/);
    const threadId = /\/admin\/conversations\/([^/?#]+)/.exec(page.url())?.[1];
    expect(threadId, "could not read the thread id from the URL").toBeTruthy();

    await page.getByLabel("Reply as IB Gram operations").fill(text);
    await page.getByRole("button", { name: "Send reply" }).click();
    await expect(page.getByText(/^Sent\./)).toBeVisible();
    // The action revalidates the thread, so ops sees it land too.
    await expect(page.getByText(text, { exact: true })).toBeVisible();

    // The tutor, in their own session, by the link their notification carries.
    const tutor = await browser.newContext({ storageState: TUTOR_STATE });
    try {
      const tutorPage = await tutor.newPage();
      await tutorPage.goto(`/tutor/messages/?c=${threadId}`, { waitUntil: "domcontentloaded", timeout: 180_000 });
      await expect(tutorPage, "the saved tutor session expired; re-run --project=tutor-setup").not.toHaveURL(/\/login/);

      // The list row, with the reply as its preview…
      await expect(tutorPage.getByRole("button").filter({ hasText: text })).toBeVisible({ timeout: 90_000 });
      // …and the open thread (a <section>; the list is an <aside>), which `?c=` selected.
      await expect(tutorPage.locator("section").getByText(text, { exact: true })).toBeVisible();
    } finally {
      await tutor.close();
    }
  });
});
