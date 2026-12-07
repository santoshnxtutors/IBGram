import { expect, test, type Page } from "@playwright/test";

/**
 * The roster, and what a tutor is owed a straight answer about on it.
 *
 * teacherplan.md §7 Phase T5 names the roster's contents — "every current and
 * past student with subject, sessions remaining, attendance track, attainment
 * band, last class, next class, last message" — and §5 puts the per-student
 * record behind it. `src/lib/tutor/__tests__/roster-scope.test.ts` already pins
 * the isolation rule as a pure function. This spec pins the two things it
 * cannot see: that the page is built from real rows, and that the figures on it
 * agree with each other.
 *
 * ## The roster has two sources, and both have to be on it
 *
 * A student reaches a tutor either by having classes (`TeachingSession`) or by
 * being assigned one (`TuitionPackage` — a student, a tutor, a subject, a rate
 * and a period, which is what an assignment is in this schema). Keying the
 * roster on classes alone meant an operator could assign somebody and the
 * tutor's Students page would still read "No students yet" with a paid package
 * against their name. Both paths are asserted here, separately, so a
 * regression in either one fails with its own sentence.
 *
 * ## Nothing here passes on an empty roster
 *
 * Each test finds real rows and asserts about them, or SKIPS with the exact
 * command that creates them.
 */

/** Classes, registers and lesson notes for three students. */
const SEED_CLASSES = "npx tsx --env-file=.env scripts/dev-sandbox-tutor.ts --write";
/** A package (12 of 20 used, 90-day period) and the payment behind it. */
const SEED_PACKAGE = "npx tsx --env-file=.env scripts/dev-sandbox-student.ts --write";

async function waitForTokens(page: Page): Promise<void> {
  await page.waitForLoadState("load");
  await page.waitForFunction(
    () => getComputedStyle(document.documentElement).getPropertyValue("--ac-navy-500").trim() !== "",
    null,
    { timeout: 90_000 },
  );
}

async function openRoster(page: Page): Promise<void> {
  const response = await page.goto("/tutor/students/", { waitUntil: "domcontentloaded", timeout: 180_000 });
  expect(response?.status(), `/tutor/students/ returned ${response?.status()}`).toBeLessThan(400);
  await expect(page, "the saved tutor session was rejected").not.toHaveURL(/\/login/);
  await expect(page.getByRole("heading", { level: 1, name: /Your students/i })).toBeVisible({ timeout: 90_000 });
  await waitForTokens(page);

  if (await page.getByText(/Create your tutor profile first/i).first().isVisible().catch(() => false)) {
    test.skip(true, `The signed-in login has no tutor row. Seed one with: ${SEED_CLASSES}`);
  }

  // A tutor row that exists but whose teaching tables do not: an honest answer,
  // and not one the figures below can be checked against.
  if (await page.getByText(/is not switched on yet/i).first().isVisible().catch(() => false)) {
    test.skip(true, "The teaching, package and family tables are not migrated on this database.");
  }
}

/** Every row on the roster, the way the page actually renders it. */
function rosterRows(page: Page) {
  return page.getByRole("link", { name: /'s record$/ });
}

/**
 * The `<li>` each of those links sits in.
 *
 * Keyed on the record link's label as well as its href. With `trailingSlash`
 * on, the side rail's own "Students" item links to `/tutor/students/` too, and
 * it is the first `<li>` in the DOM — so on the href alone, `.first()` was a
 * nav item with no figures in it.
 */
const ROSTER_ITEM = `li:has(a[href^="/tutor/students/"][aria-label$="'s record"])`;

function rosterItems(page: Page) {
  return page.locator(ROSTER_ITEM);
}

async function skipIfEmpty(page: Page): Promise<void> {
  if (await page.getByText(/^No students yet$/i).first().isVisible().catch(() => false)) {
    test.skip(
      true,
      `This tutor has no students, so the roster has nothing to show. Seed them with: ${SEED_CLASSES} ` +
        `(and ${SEED_PACKAGE} for the package figures).`,
    );
  }
}

/** The rail, by label. The roster's four cells are all plain counts. */
async function readRail(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const text = (node: Element | null | undefined) => (node?.textContent ?? "").trim();
    const out: Record<string, string> = {};
    for (const label of Array.from(document.querySelectorAll(".ac-section"))) {
      const value = label.parentElement?.querySelector(".ac-num");
      if (!value) continue;
      const name = text(label);
      if (!(name in out)) out[name] = text(value);
    }
    return out;
  });
}

test.describe("tutor roster", () => {
  test("the roster is built from this tutor's own rows, and the counts agree", async ({ page }) => {
    test.setTimeout(300_000);
    await openRoster(page);
    await skipIfEmpty(page);

    const rows = rosterRows(page);
    const count = await rows.count();
    expect(count, "the roster rendered neither a row nor its empty state").toBeGreaterThan(0);

    // The section heading states the count. If it disagrees with the number of
    // rows, one of the two is computed from something other than the rows.
    await expect(
      page.getByRole("heading", { name: new RegExp(`Roster · ${count}$`) }),
      `the heading does not say "Roster · ${count}"`,
    ).toBeVisible();

    const rail = await readRail(page);
    expect(rail["Taught ever"], `the rail has no "Taught ever". Read: ${JSON.stringify(rail)}`).toBe(String(count));

    /**
     * Every row is marked either active or past, and "Teaching now" is how many
     * of them are active. Colour never carries this on its own — the status dot
     * has the word beside it, which is the only reason it is countable here at
     * all. Counted in one `evaluate` over the rows rather than with a text
     * locator, because "active" is a substring of other labels elsewhere on the
     * page and a nested match would double it.
     */
    const active = await page.evaluate(
      (selector) =>
        Array.from(document.querySelectorAll(selector)).filter((item) =>
          Array.from(item.querySelectorAll("span")).some((span) => (span.textContent ?? "").trim() === "active"),
        ).length,
      ROSTER_ITEM,
    );
    expect(
      rail["Teaching now"],
      `${active} rows are marked active but the rail says "${rail["Teaching now"]}" are being taught now`,
    ).toBe(String(active));

    // Each row points at its own record, and the href is a real id rather than
    // a placeholder.
    for (let index = 0; index < count; index += 1) {
      const href = await rows.nth(index).getAttribute("href");
      expect(href, `row ${index + 1} has no link to its record`).toMatch(/^\/tutor\/students\/[A-Za-z0-9_-]+\/?$/);
    }
  });

  test("a student assigned through a package shows sessions used, total and the period", async ({ page }) => {
    test.setTimeout(300_000);
    await openRoster(page);
    await skipIfEmpty(page);

    /**
     * `used/total` in the Sessions column, found by its own hook rather than by
     * shape: the mark column one cell over renders "4/5", so a `\d+/\d+` text
     * match would eventually read a 1-5 lesson-note average as a package
     * balance.
     */
    const counts = page.locator(".t5-sessions-count");
    if ((await counts.count()) === 0) {
      test.skip(
        true,
        "No student on this roster holds a live TuitionPackage, so there is no used/total to check. " +
          `Seed one with: ${SEED_PACKAGE}`,
      );
    }

    const used = counts.first();
    await expect(used).toBeVisible();
    const pair = (await used.textContent())?.trim() ?? "";
    const [usedCount = NaN, total = NaN] = pair.split("/").map((part) => Number(part.trim()));
    expect(Number.isFinite(usedCount) && Number.isFinite(total), `"${pair}" is not a used/total pair`).toBe(true);
    expect(usedCount, `${usedCount} sessions used out of ${total} is not possible`).toBeLessThanOrEqual(total);

    /**
     * What is left is the difference, said in words under the pair — not a
     * second figure that could drift from it. Clamped at zero, because a
     * correction can push `sessionsUsed` past `sessionsTotal` and "−2 left" is
     * not a number anybody can teach.
     *
     * The VISIBLE match: the row carries the figure twice on purpose — the
     * labelled narrow-screen line ("12/20 taught, 8 left", `xl:hidden`) and
     * the Sessions column — and the narrow line comes first in the DOM, so a
     * bare `.first()` read the copy this viewport hides.
     */
    const left = Math.max(0, total - usedCount);
    const row = rosterItems(page).filter({ hasText: pair }).first();
    await expect(
      row.getByText(new RegExp(`\\b${left} left\\b`)).filter({ visible: true }).first(),
      `the row shows ${pair} but does not say ${left} are left`,
    ).toBeVisible();

    /**
     * And the period. §T5 asks for the assignment's own span, because "8 left"
     * does not say whether there is a month or a week to teach them in.
     * Either a real date range or an explicit "no end date" — never silence.
     */
    await expect(
      row.getByText(/\d{1,2} \w{3}\s+–\s+\d{1,2} \w{3}|from \d{1,2} \w{3}, no end date/).first(),
      "the row shows a package but not the period it runs for",
    ).toBeVisible();
  });

  test("the record behind a row opens, and shows the same student", async ({ page }) => {
    test.setTimeout(300_000);
    await openRoster(page);
    await skipIfEmpty(page);

    const first = rosterRows(page).first();
    const label = (await first.getAttribute("aria-label")) ?? "";
    const name = label.replace(/^Open /, "").replace(/'s record$/, "").trim();
    expect(name, `could not read a student's name out of "${label}"`).not.toBe("");

    await first.click();
    await page.waitForURL(/\/tutor\/students\/[^/]+\/?$/, { timeout: 120_000 });
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible({ timeout: 90_000 });
    await waitForTokens(page);

    // The record is the classes, the registers and the notes for this student —
    // all of it from `TeachingSession`, so the count on the heading is the
    // honest answer and a zero would have to say so in words.
    const classes = page.getByRole("heading", { name: /^Classes · \d+$/ });
    await expect(classes, "the record does not say how many classes it covers").toBeVisible();
    const heading = (await classes.textContent()) ?? "";
    const covered = Number(heading.replace(/\D/g, ""));
    if (covered === 0) {
      await expect(
        page.getByText(/No classes recorded/i),
        "the record shows zero classes without saying so",
      ).toBeVisible();
    } else {
      // One `<li>` per class, each carrying its own date.
      expect(
        await page.locator("li").getByText(/^\d{1,2} \w+ \d{4}$/).count(),
        `the heading says ${covered} classes but no dated rows were rendered`,
      ).toBeGreaterThan(0);
    }

    // Parent contact is consented or it is explained. Never blank.
    await expect(page.getByRole("heading", { name: /^Parent$/ })).toBeVisible();
  });

  test("a student who is not this tutor's is not found", async ({ page }) => {
    test.setTimeout(300_000);

    /**
     * The isolation rule, end to end. `studentFor()` makes "not yours" and
     * "not there" the same answer on purpose — rendering anything else would
     * confirm the existence of a record this tutor has no business knowing
     * about — so a 404 here is the whole assertion.
     *
     * A syntactically valid id that belongs to nobody, not a malformed one: the
     * point is that the LOOKUP is scoped, not that the router rejects rubbish.
     */
    const response = await page.goto("/tutor/students/cmxnotarealstudentid0000/", {
      waitUntil: "domcontentloaded",
      timeout: 180_000,
    });
    expect(
      response?.status(),
      `a student id that is not this tutor's returned ${response?.status()}, not 404`,
    ).toBe(404);
  });

  test("the roster reads at 360px without scrolling sideways", async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 360, height: 740 });
    await openRoster(page);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `/tutor/students/ overflows by ${overflow}px at 360`).toBeLessThanOrEqual(1);

    await skipIfEmpty(page);

    /**
     * Below 1280px the six columns become one wrapped line of LABELLED facts.
     * The column header is `hidden xl:flex`, so a visible "Attendance" label
     * at 360px can only be the phone layout — if it is missing, the row
     * rendered as a table squeezed into a phone, which is a line of clipped
     * figures rather than an error anybody would notice.
     */
    const row = rosterItems(page).first();
    await expect(row.getByText(/^Attendance /), "the roster row did not restack on a phone").toBeVisible();
    await expect(
      row.locator(".t5-sessions"),
      "the sessions figure is missing on a phone",
    ).toBeVisible();
  });
});
