import { expect, test, type Page } from "@playwright/test";

/**
 * Earnings, as a tutor who is about to argue about a figure reads it.
 *
 * teacherplan.md §7 Phase T4 names this file and its done-when:
 *
 * > the ledger sums to the payout, every figure matches what the admin finance
 * > console shows for the same period, and a tax-usable statement downloads for
 * > any past period.
 *
 * ## What this spec actually proves
 *
 * It adds up the rendered lines and compares them against the strip the page
 * prints under them, and it adds up the four states on the rail and compares
 * them against the same total. Both are read back out of the DOM, so they catch
 * the one failure a unit test over `buildEarningsLedger` cannot: a page that
 * sums correctly and then renders a different number. A tutor acts on this
 * figure, so a plausible wrong one is worse than none at all.
 *
 * ## Why every test here can skip, and why that is not a loophole
 *
 * There is no money in a clean database. A spec that renders an empty state and
 * passes has proved that an empty state renders — worth nothing on the page
 * where somebody checks whether they were paid. So each test either finds real
 * rows and makes a hard assertion about them, or SKIPS with the exact command
 * that creates them. Nothing here passes on nothing.
 */

/** No money arrives in a clean database. This is what puts it there. */
const SEED = "npx tsx --env-file=.env scripts/dev-sandbox-student.ts --write";

/** The earnings page's own words when the period is empty. */
const NOTHING_EARNED = /Nothing earned in the last 12 months/i;

/**
 * "₹20,000.00" → 2000000 paise.
 *
 * Integer paise, never a float. The whole money layer exists because 0.1 + 0.2
 * is 0.30000000000000004, and a spec that reconciled the ledger with
 * `parseFloat` would eventually fail for its own arithmetic rather than for the
 * product's. The fraction is read as two digits of TEXT and concatenated, so
 * nothing is ever multiplied by 100.
 */
function paise(text: string): number {
  const trimmed = text.trim();
  const negative = trimmed.startsWith("-") || trimmed.startsWith("−");
  const cleaned = trimmed.replace(/[^\d.]/g, "");
  const [whole = "", fraction = ""] = cleaned.split(".");
  const value = Number(`${whole || "0"}${`${fraction}00`.slice(0, 2)}`);
  if (!Number.isFinite(value)) throw new Error(`could not read a money figure from "${text}"`);
  return negative ? -value : value;
}

const rupees = (value: number) => `₹${(value / 100).toFixed(2)}`;

/**
 * Wait until the design tokens are live, because nothing here can be measured
 * before they are.
 *
 * In dev the stylesheet is injected after `domcontentloaded`, and until it lands
 * no media query has applied — so the `lg:` cells this spec reads its figures
 * out of are not the ones a desktop tutor sees. Same guard as
 * `tutor-shell.spec.ts`, same reason: a false pass is the one failure mode a
 * money gate must not have.
 */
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
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible({ timeout: 90_000 });
  await waitForTokens(page);
}

/**
 * "Not switched on yet" and "no tutor row" are honest answers, not test cases.
 *
 * `what` is matched exactly rather than looking for the phrase anywhere on the
 * page: /tutor/payouts/ renders its own banner for *payout preferences*, which
 * arrive in a later migration than the statements themselves, and skipping the
 * statement reconciliation because a preferences form is missing would report
 * the wrong reason for the wrong surface.
 */
async function skipIfUnavailable(page: Page, what: RegExp): Promise<void> {
  const banner = page.getByText(what).first();
  if (await banner.isVisible().catch(() => false)) {
    test.skip(true, `${(await banner.textContent())?.trim()} — so there is nothing here to reconcile.`);
  }
  if (await page.getByText(/cannot find your tutor profile/i).isVisible().catch(() => false)) {
    test.skip(true, `The signed-in login has no tutor row. Seed one with: ${SEED}`);
  }
}

/**
 * Every rendered line, the strip under them, and the rail above them.
 *
 * Read in ONE `evaluate` so the three cannot be sampled from different renders.
 *
 * Each `.t4-lines` row carries three `.t4-cell` elements in column order —
 * gross, the fee with its rate underneath, and what the tutor keeps. Gross is
 * the first and net is the last; the middle one is read as text only, never
 * parsed, because it holds "20.00% · house default" beside the amount and a
 * digit-stripping parse would read the rate as money.
 */
async function readMoney(page: Page) {
  return page.evaluate(() => {
    const text = (node: Element | null | undefined) => (node?.textContent ?? "").trim();

    const rows = Array.from(document.querySelectorAll(".t4-lines")).map((row) => {
      const cells = Array.from(row.querySelectorAll(".t4-cell"));
      return {
        gross: text(cells[0]),
        net: text(cells[cells.length - 1]),
        reference: text(row.querySelector("code")),
        /** The rate and where it came from. Text, not a figure. */
        working: text(cells[1]),
      };
    });

    const strip = document.querySelector(".t4-totals");
    const figures = strip ? Array.from(strip.querySelectorAll(".ac-num")).map(text) : [];

    /**
     * The metric rail, by label rather than by position, so reordering the
     * cells cannot quietly change what is being compared. Anything inside a
     * ledger row or inside the totals strip is excluded: those carry the same
     * labels ("Gross", "You keep") against different numbers.
     */
    const metrics: Record<string, string> = {};
    for (const label of Array.from(document.querySelectorAll(".ac-section"))) {
      if (label.closest(".t4-lines") || label.closest(".t4-totals")) continue;
      const parent = label.parentElement;
      const value = parent?.querySelector(".ac-num");
      if (!value) continue;
      const name = text(label);
      if (!(name in metrics)) metrics[name] = text(value);
    }

    // innerText, not textContent: the strip's parts are separate boxes, and
    // textContent glues them together ("Last 12 months1 line"), which hides
    // the very count the assertion below looks for.
    return { rows, figures, metrics, stripText: ((strip as HTMLElement | null)?.innerText ?? "").trim() };
  });
}

test.describe("tutor earnings", () => {
  test("every line adds up to the strip printed under it", async ({ page }) => {
    test.setTimeout(300_000);
    await open(page, "/tutor/earnings/", /^Earnings$/);
    await skipIfUnavailable(page, /Earnings is not switched on yet/i);

    if (await page.getByText(NOTHING_EARNED).isVisible().catch(() => false)) {
      test.skip(true, `No earnings exist for this tutor, so there is nothing to reconcile. Seed them with: ${SEED}`);
    }

    const { rows, figures, stripText } = await readMoney(page);

    expect(rows.length, "the ledger rendered no lines, and no empty state either").toBeGreaterThan(0);
    expect(figures.length, `the totals strip rendered no figures. Strip text: "${stripText}"`).toBeGreaterThanOrEqual(
      3,
    );

    // Gross, −fee, net — the order `TotalsStrip` lays them out in.
    const [stripGross = "", stripFee = "", stripNet = ""] = figures;

    const sumGross = rows.reduce((total, row) => total + paise(row.gross), 0);
    const sumNet = rows.reduce((total, row) => total + paise(row.net), 0);

    expect(
      rupees(sumGross),
      `the ${rows.length} lines add up to ${rupees(sumGross)} gross; the strip says ${stripGross}`,
    ).toBe(rupees(paise(stripGross)));

    expect(
      rupees(sumNet),
      `the ${rows.length} lines add up to ${rupees(sumNet)} net; the strip says ${stripNet}`,
    ).toBe(rupees(paise(stripNet)));

    // And the fee is the difference between the two, not a third figure.
    expect(
      rupees(sumGross - sumNet),
      `gross minus net is ${rupees(sumGross - sumNet)}; the strip charges ${stripFee}`,
    ).toBe(rupees(Math.abs(paise(stripFee))));

    // The count on the strip is the number of lines above it.
    expect(stripText, `the strip does not say how many lines it covers: "${stripText}"`).toMatch(
      new RegExp(`\\b${rows.length}\\b\\s+lines?`),
    );
  });

  test("the four states on the rail account for the whole period", async ({ page }) => {
    test.setTimeout(300_000);
    await open(page, "/tutor/earnings/", /^Earnings$/);
    await skipIfUnavailable(page, /Earnings is not switched on yet/i);

    if (await page.getByText(NOTHING_EARNED).isVisible().catch(() => false)) {
      test.skip(true, `No earnings exist for this tutor, so the rail has nothing to split. Seed them with: ${SEED}`);
    }

    const { metrics } = await readMoney(page);
    const LABELS = ["Paid out", "In a statement", "Not yet in a statement", "Last 12 months"] as const;

    for (const label of LABELS) {
      expect(metrics[label], `the rail is missing "${label}". Read: ${JSON.stringify(metrics)}`).toBeTruthy();
    }

    const parts =
      paise(metrics["Paid out"]!) + paise(metrics["In a statement"]!) + paise(metrics["Not yet in a statement"]!);
    const total = paise(metrics["Last 12 months"]!);

    /**
     * The sum a tutor would do by hand: paid, plus in a statement, plus not yet
     * in one, IS the period total. Every line is in exactly one of the three
     * states, so a mismatch means a line is counted twice or a cell is showing
     * a figure no line produced.
     */
    expect(
      rupees(parts),
      `paid + in a statement + pending is ${rupees(parts)}, but the period total reads ${metrics["Last 12 months"]}`,
    ).toBe(rupees(total));
  });

  test("a line can be traced, and queried without leaving the page", async ({ page }) => {
    test.setTimeout(300_000);
    await open(page, "/tutor/earnings/", /^Earnings$/);
    await skipIfUnavailable(page, /Earnings is not switched on yet/i);

    if (await page.getByText(NOTHING_EARNED).isVisible().catch(() => false)) {
      test.skip(true, `No earnings exist for this tutor, so there is no line to query. Seed them with: ${SEED}`);
    }

    const { rows } = await readMoney(page);
    expect(rows.length).toBeGreaterThan(0);

    // §8: "if a number cannot be explained on the screen that shows it, it does
    // not ship". Every line carries its ledger coordinate and its rate.
    for (const [index, row] of rows.entries()) {
      expect(row.reference, `line ${index + 1} carries no ledger reference to trace`).not.toBe("");
      expect(row.working, `line ${index + 1} shows a fee with no rate or source beside it`).toMatch(/%|₹/);
    }

    /**
     * §T4: "a dispute on one session opens a thread with that session
     * attached". The row's figures ride along as hidden fields, so the thread
     * still says what was disputed even if the row is corrected afterwards —
     * which is exactly the case somebody will need to read.
     */
    const first = page.locator(".t4-lines").first();
    const attached = await first
      .locator('input[type="hidden"]')
      .evaluateAll((nodes) =>
        Object.fromEntries(
          nodes.map((node) => [(node as HTMLInputElement).name, (node as HTMLInputElement).value]),
        ),
      );
    for (const field of ["rowId", "earnedAt", "student", "gross", "commission", "net", "rate"]) {
      expect(attached[field], `the query form does not attach "${field}" to the thread`).toBeTruthy();
    }

    await first.getByText("Query this line").click();
    await first.getByLabel(/What looks wrong/i).fill("The fee looks higher than the rate shown");
    await first
      .getByLabel(/Tell finance what you expected/i)
      .fill("The rate on this line reads differently from the one on my last statement. Please check it.");
    await first.getByRole("button", { name: /Send to finance/i }).click();

    // One outcome either way. A failure is re-thrown WITH its own sentence,
    // which says more than a timeout waiting on a success selector.
    await expect(first.locator('[role="status"], [role="alert"]')).toBeVisible({ timeout: 60_000 });
    const failed = first.locator('[role="alert"]');
    if (await failed.isVisible().catch(() => false)) {
      throw new Error(`raising a query on a ledger line failed: ${(await failed.textContent())?.trim()}`);
    }
    await expect(first.getByRole("link", { name: /Open the thread/i })).toBeVisible();
  });

  test("a statement reconciles with the lines behind it", async ({ page }) => {
    test.setTimeout(300_000);
    await open(page, "/tutor/payouts/", /Statements/);
    await skipIfUnavailable(page, /Statements is not switched on yet/i);

    // A statement's own link, not the rail's or the sub-nav's link to this list.
    const statements = page.locator('main a[href^="/tutor/payouts/"]:not([href="/tutor/payouts/"])');
    if ((await statements.count()) === 0) {
      /**
       * Deliberately NOT seeded here, and deliberately not faked.
       *
       * A `Payout` row is what the business pays against, and writing one is an
       * approval — it happens on the admin finance desk, performed by somebody
       * who has checked the figures. Nothing in `scripts/` writes one for that
       * reason. So this test says where the row comes from and stops, rather
       * than inventing a statement to assert about.
       */
      test.skip(
        true,
        "No approved or paid statement exists for this tutor, so there is nothing to reconcile against. " +
          "Approve one on the admin finance desk at /admin/payouts for a period covering the lines on " +
          `/tutor/earnings/ (seed those with: ${SEED}), then re-run.`,
      );
    }

    await statements.first().click();
    await page.waitForURL(/\/tutor\/payouts\/[^/]+\/?$/, { timeout: 120_000 });
    await expect(page.getByRole("heading", { level: 1, name: /Payout statement/i })).toBeVisible({ timeout: 90_000 });
    await waitForTokens(page);

    /**
     * The statement says so ITSELF when the stored figure and the lines
     * disagree — `statementProblems()` writes those sentences into a
     * `role="alert"`. So the assertion is that it is NOT saying so: a visible
     * warning here means the tutor was paid a number their own rows do not add
     * up to, which is the single most serious thing this surface can report.
     */
    const mismatch = page.getByText(/This document does not add up/i);
    if (await mismatch.isVisible().catch(() => false)) {
      const detail = await page.locator('[role="alert"]').first().textContent();
      throw new Error(`the statement does not reconcile with its own lines: ${detail?.trim()}`);
    }

    const { rows } = await readMoney(page);
    expect(rows.length, "the statement rendered no lines, so nothing explains the amount it paid").toBeGreaterThan(0);

    // `DocTotals` is a definition list, not the `.t4-totals` strip: gross, less
    // commission, then what was paid.
    const totals = page.locator("dl").filter({ hasText: /Gross earnings/i }).first();
    const figures = await totals.locator("dd").allTextContents();
    expect(figures.length, "the statement document shows no totals").toBeGreaterThanOrEqual(3);

    const sumNet = rows.reduce((total, row) => total + paise(row.net), 0);
    expect(
      rupees(sumNet),
      `the statement's ${rows.length} lines add up to ${rupees(sumNet)}; the document paid ${figures[2]}`,
    ).toBe(rupees(paise(figures[2]!)));
  });

  test("the ledger reads at 360px without scrolling sideways", async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 360, height: 740 });
    await open(page, "/tutor/earnings/", /^Earnings$/);
    await skipIfUnavailable(page, /Earnings is not switched on yet/i);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `/tutor/earnings/ overflows by ${overflow}px at 360`).toBeLessThanOrEqual(1);

    if (await page.getByText(NOTHING_EARNED).isVisible().catch(() => false)) {
      test.skip(true, `No earnings exist, so no line was laid out at 360px. Seed them with: ${SEED}`);
    }

    /**
     * Below `lg` the table restacks into labelled facts — the `.t4-stacked`
     * spans — and the columns hide. If neither is on screen the row rendered as
     * a table squeezed into 360px, which is the `min-w-0` defect and which
     * reads as a row of clipped figures rather than as an error.
     */
    const row = page.locator(".t4-lines").first();
    await expect(row.locator(".t4-stacked").first(), "the ledger row did not restack on a phone").toBeVisible();
    for (const label of ["Gross", "You keep"]) {
      await expect(
        row.getByText(label, { exact: false }).first(),
        `"${label}" is not labelled on the phone layout`,
      ).toBeVisible();
    }
  });
});
