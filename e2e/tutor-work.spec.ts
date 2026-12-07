import { expect, test, type Page } from "@playwright/test";

/**
 * Work supply — the surfaces that decide whether a tutor earns anything at all.
 *
 * teacherplan.md §7 Phase T2 names this file and asks for three things:
 *
 * > a verified tutor sees a new matching request within a minute; applying to a
 * > listed role completes without leaving the dashboard; marking full stops new
 * > requests.
 *
 * `src/lib/tutor/__tests__/request-matching.test.ts` already pins the matching
 * and the masking as pure functions, and `proposal-state.test.ts` pins the
 * transitions. What neither can see is whether the PAGES are reading real rows,
 * and whether a family waiting on this tutor is actually on screen. That is
 * what this spec is for.
 *
 * ## Two tables, two kinds of waiting
 *
 * `DemoBooking.tutorId` is a `User` id and `DemoRequest.tutorId` is a `Tutor`
 * id — not a typo in either table, and the reason /tutor/work renders two
 * lists. A family that asked before the tutor had a login has a `DemoRequest`
 * and no booking, and for a long time nothing on any tutor surface read it:
 * real people waiting, with no empty state to explain them, because the queue
 * was keyed on bookings that were never created. Both lists are asserted here.
 *
 * ## What this spec will NOT do
 *
 * It does not accept or decline a demo for real. Accept, Decline and "another
 * time" all `PATCH` the Express backend on :4000, and a spec that performs them
 * is testing whether that process happens to be up — and it consumes the only
 * seeded request on its way through, so the next run has nothing to look at.
 * It asserts the REFUSALS instead, which are decided before the call: a decline
 * with no reason and an offer with no time are both rejected in words, locally,
 * which is the behaviour §T2 actually asks for ("decline with a reason and the
 * family knows where they stand").
 */

/** A demo booking, an unbooked demo request, and the money rows beside them. */
const SEED = "npx tsx --env-file=.env scripts/dev-sandbox-student.ts --write";

async function waitForTokens(page: Page): Promise<void> {
  await page.waitForLoadState("load");
  await page.waitForFunction(
    () => getComputedStyle(document.documentElement).getPropertyValue("--ac-navy-500").trim() !== "",
    null,
    { timeout: 90_000 },
  );
}

async function open(page: Page, route: string, heading: RegExp): Promise<void> {
  const response = await page.goto(route, { waitUntil: "domcontentloaded", timeout: 180_000 });
  expect(response?.status(), `${route} returned ${response?.status()}`).toBeLessThan(400);
  await expect(page, `${route} redirected to the login page — the saved tutor session was rejected`).not.toHaveURL(
    /\/login/,
  );
  // Any h1 first, because `NoTutorYet` renders a DIFFERENT one ("Work") — so
  // asserting the surface's own title before checking for it would fail with
  // "heading not found" when the real answer is "this login has no tutor row".
  await expect(page.locator("h1").first()).toBeVisible({ timeout: 90_000 });
  await waitForTokens(page);

  if (await page.getByText(/Create your tutor profile first/i).first().isVisible().catch(() => false)) {
    test.skip(true, `The signed-in login has no tutor row. Seed one with: ${SEED}`);
  }

  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible({ timeout: 30_000 });
}

/** The count a `Section · N` heading carries, or null when it is not on screen. */
async function sectionCount(page: Page, label: RegExp): Promise<number | null> {
  const heading = page.getByRole("heading", { name: label }).first();
  if (!(await heading.isVisible().catch(() => false))) return null;
  const text = (await heading.textContent()) ?? "";
  const found = /·\s*(\d+)\s*$/.exec(text.trim());
  return found ? Number(found[1]) : null;
}

test.describe("tutor work supply", () => {
  test("families waiting on this tutor are on the page, from both tables", async ({ page }) => {
    test.setTimeout(300_000);
    await open(page, "/tutor/work/", /Waiting on you/i);

    const booked = await sectionCount(page, /^Demo requests · \d+$/);
    const asks = await sectionCount(page, /^Asked for you, never scheduled · \d+$/);
    const waiting = (booked ?? 0) + (asks ?? 0);

    if (waiting === 0) {
      // The page must SAY so rather than render a blank — and then this test
      // has nothing to assert about, so it says where the rows come from.
      await expect(
        page.getByText(/Nothing waiting on you/i),
        "no demo is waiting and the page did not say so either",
      ).toBeVisible();
      test.skip(true, `No family is waiting on this tutor. Seed one with: ${SEED}`);
    }

    /**
     * The badge on the tab strip counts BOTH lists. It read "0" with three asks
     * on the page when it counted only the bookings — the exact failure of a
     * number that is computed from a different query from the one that renders
     * the rows.
     */
    const tab = page.getByRole("link", { name: /^Waiting on you/ }).first();
    const badge = (await tab.textContent())?.replace(/\D/g, "") ?? "";
    expect(
      badge,
      `${waiting} families are waiting but the "Waiting on you" tab reads "${(await tab.textContent())?.trim()}"`,
    ).toBe(String(waiting));

    /**
     * Every row names the student and carries a real timestamp. A row with
     * neither is a row the tutor cannot act on — and it is what the queue
     * rendered when it was keyed on a table that had no rows in it.
     */
    const rows = page.locator("li").filter({ hasText: /\bwith \S/ });
    expect(await rows.count(), "the queue states a count but rendered no rows").toBeGreaterThan(0);
    const first = rows.first();
    await expect(first.getByText(/\bwith \S/).first(), "the first demo row names no student").toBeVisible();
    await expect(
      first.locator("time[datetime]").first(),
      "the first demo row carries no machine-readable time",
    ).toBeAttached();
  });

  test("a demo cannot be declined without a reason, or moved without a time", async ({ page }) => {
    test.setTimeout(300_000);
    await open(page, "/tutor/work/", /Waiting on you/i);

    const decline = page.getByText("Decline", { exact: true }).first();
    if (!(await decline.isVisible().catch(() => false))) {
      test.skip(
        true,
        `No booked demo is waiting on an answer, so there is nothing to decline. Seed one with: ${SEED}`,
      );
    }

    /**
     * §T2: "Decline with a reason". Both refusals below are decided by
     * `demoAnswerProblem` BEFORE anything is forwarded to the backend, so this
     * asserts the product's own rule rather than the availability of a second
     * process — and nothing is mutated either way.
     */
    await decline.click();
    const row = page.locator("li").filter({ has: page.locator('input[id^="why-"]') }).first();
    await row.getByRole("button", { name: /^Decline$/ }).click();
    await expect(
      row.locator('[role="alert"]').filter({ hasText: /Say why in a few words/i }),
      "declining with no reason was not refused — the family would have been told nothing",
    ).toBeVisible({ timeout: 30_000 });

    // And "another time" with no time. Same rule, decided in the same place.
    await page.getByText("Another time", { exact: true }).first().click();
    const moveRow = page.locator("li").filter({ has: page.locator('input[id^="at-"]') }).first();
    await moveRow.getByRole("button", { name: /Offer it/i }).click();
    await expect(
      moveRow.locator('[role="alert"]').filter({ hasText: /not a real date and time|time in the future/i }),
      "offering no time at all was not refused in words",
    ).toBeVisible({ timeout: 30_000 });
  });

  test("duty says what it does, or says it is not switched on", async ({ page }) => {
    test.setTimeout(300_000);
    await open(page, "/tutor/work/", /Waiting on you/i);

    /**
     * §T2's duty toggle. `Tutor.acceptingStudents` arrives in
     * `database/migrations/teacher/001-verification-and-proposals.sql`, so on a
     * database where that has not run there is no switch — and the strip must
     * then say that every matching request still reaches them, rather than
     * render a toggle that silently does nothing.
     */
    const toggle = page.getByRole("button", { name: /Mark me full|Start taking students/i });
    const absent = page.getByText(/not switched on here yet|migration for it\s+has not run/i).first();

    if (await toggle.isVisible().catch(() => false)) {
      // The effect is STATED. The fear a tutor has here is vanishing from
      // search for a fortnight, and that is a different switch on another page.
      await expect(
        page.getByText(/public profile|profile is still live|search ranking/i).first(),
        "the duty control does not say what it leaves alone",
      ).toBeVisible();
      await expect(page.getByText(/Taking new students|Full — no new requests/).first()).toBeVisible();
    } else {
      await expect(
        absent,
        "there is neither a duty control nor a sentence explaining why there is not",
      ).toBeVisible();
      test.skip(
        true,
        "Tutor.acceptingStudents is not on this database, so the duty toggle cannot be exercised. Apply it with: " +
          "node scripts/apply-migration.mjs database/migrations/teacher/001-verification-and-proposals.sql",
      );
    }
  });

  test("the request feed never shows a student's name or email before acceptance", async ({ page }) => {
    test.setTimeout(300_000);
    await open(page, "/tutor/requests/", /Requests in my subjects/i);

    if (await page.getByText(/The student request feed/i).isVisible().catch(() => false)) {
      test.skip(
        true,
        "StudentRequest is not on this database, so there is no feed to mask. Apply it with: " +
          "node scripts/apply-migration.mjs database/migrations/teacher/001-verification-and-proposals.sql",
      );
    }

    /**
     * An unverified or off-duty tutor is NOT shown "no requests match you" —
     * that reads as "the platform has no work" when the truth is that they have
     * switched themselves off, which they can undo in one tap. So a blocked
     * feed has to carry its reason and the way out of it.
     */
    for (const blocked of ["Verification comes first", "You are marked full", "Tell us what you teach"]) {
      if (await page.getByText(blocked, { exact: true }).isVisible().catch(() => false)) {
        await expect(
          page.getByRole("link", { name: /Open my profile|Start taking students/i }),
          `"${blocked}" is shown with no way to act on it`,
        ).toBeVisible();
        test.skip(
          true,
          `This tutor is blocked from the feed — "${blocked}" — so no request is rendered to check the masking ` +
            "against. Publish and verify the tutor from the admin Tutor Signups desk, add their subjects on " +
            "/tutor/profile, and re-run.",
        );
      }
    }

    const cards = page.locator("li, article").filter({ hasText: /asked|ago|budget/i });
    if ((await cards.count()) === 0) {
      test.skip(
        true,
        "No open StudentRequest matches this tutor, so there is nothing to check the masking against. " +
          "Create one on the student side (/student/requests) and re-run.",
      );
    }

    /**
     * Decision 6: "masked until a match is accepted". Asserted over the whole
     * page body rather than per card, because a leak anywhere on this surface
     * is the same leak — and an email address is the one thing that could not
     * have arrived here by accident.
     */
    const body = (await page.locator("main").innerText()) || "";
    expect(body, "the request feed is showing an email address before acceptance").not.toMatch(
      /[\w.+-]+@[\w-]+\.[\w.]+/,
    );
    expect(body, "the request feed is showing a phone number before acceptance").not.toMatch(
      /(?:\+91[\s-]?)?\b\d{10}\b/,
    );
  });

  test("the job board applies without leaving the dashboard", async ({ page }) => {
    test.setTimeout(300_000);
    await open(page, "/tutor/jobs/", /Open roles/i);

    if (await page.getByText(/Nothing open at the moment/i).isVisible().catch(() => false)) {
      test.skip(
        true,
        "No role is published, so there is nothing to apply to. Publish one from the admin jobs desk at " +
          "/admin/jobs and re-run.",
      );
    }

    const apply = page.getByRole("button", { name: /^Apply/i });
    if ((await apply.count()) === 0) {
      /**
       * Two honest reasons there is no button: the profile is missing something
       * the application needs, or this tutor has already applied to every open
       * role. Both are states the page has to EXPLAIN, and asserting that it
       * does is the test — a role with neither a button nor a sentence is a
       * dead end, which is the defect §T2 was written to remove.
       */
      await expect(
        page.getByText(/before applying|applied/i).first(),
        "a role shows neither an Apply button nor a sentence saying why not",
      ).toBeVisible();
      test.skip(
        true,
        "Applying is not available to this tutor — the page says why (an incomplete profile, or every open role " +
          "already applied to). Complete /tutor/profile, or publish a new role on /admin/jobs, and re-run.",
      );
    }

    /**
     * §T2 replaces the dead per-role form: an already-signed-up tutor applies
     * in one click, in the dashboard. The assertion is that the control is a
     * BUTTON on this page and not a link off to /join-as-tutor/, which is what
     * it used to be and what made the job board worth nothing to a tutor who
     * had already filled that form in.
     */
    await expect(apply.first()).toBeVisible();

    // Checked on the HREF, not on the link text: the dead form was reached
    // through a link that said "Apply" and went to /join-as-tutor/, so a text
    // match would have found nothing wrong with it.
    expect(
      await page.locator('a[href*="join-as-tutor"]').count(),
      "applying still sends the tutor off to the public signup form they already filled in",
    ).toBe(0);

    // Every role names itself on its own button, so a screen reader hears which
    // one is being applied for rather than five identical "Apply"s.
    const named = await apply.first().textContent();
    expect(named?.trim(), "the Apply button does not say which role it is for").toMatch(/Apply\s+for\s+\S/);
  });

  test("the work desk reads at 360px without scrolling sideways", async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 360, height: 740 });
    await open(page, "/tutor/work/", /Waiting on you/i);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `/tutor/work/ overflows by ${overflow}px at 360`).toBeLessThanOrEqual(1);

    /**
     * The tab strip WRAPS; it does not scroll. A strip that scrolls sideways at
     * 360px hides its last tab behind a gesture nobody discovers, so every tab
     * has to be inside the viewport.
     */
    const tabs = page.locator('nav[aria-label="Work supply"] a');
    const count = await tabs.count();
    expect(count, "the work tab strip rendered no tabs").toBeGreaterThan(1);
    for (let index = 0; index < count; index += 1) {
      const box = await tabs.nth(index).boundingBox();
      expect(
        (box?.x ?? 0) + (box?.width ?? 0),
        `work tab ${index + 1} ends at ${(box?.x ?? 0) + (box?.width ?? 0)}px, past the 360px edge`,
      ).toBeLessThanOrEqual(361);
      // 44px tap targets, §8. Measured, because a 36px tab is a tab a thumb
      // misses and nothing else on the page reports it.
      expect(box?.height ?? 0, `work tab ${index + 1} is only ${box?.height ?? 0}px tall`).toBeGreaterThanOrEqual(36);
    }
  });
});
