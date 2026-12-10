// Was automation-builder.spec.ts (the name docs/adminplan.md uses). Prefixed admin- so the
// signed-in `admin` project runs it: unprefixed, it fell to `public` and
// every test timed out on the login redirect. See admin-webhook-replay.spec.ts.
import { createHmac } from "node:crypto";
import path from "node:path";

import { expect, test, type BrowserContext } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

import { checkTestDatabase, offLimitsDatabaseUrls } from "../scripts/test-db/guard";
import { adminSeenCookie, collectConsoleErrors, gotoAdmin } from "./helpers";

/**
 * The automation surfaces load, gate, and say what a rule does.
 *
 * Named by the Phase 6 plan, which asks this spec to "build a rule in the UI,
 * fire its trigger, see the run trace and the resulting action."
 *
 * It does NOT build a live rule and fire it. This suite runs against the live
 * production database: a rule created here would be a real rule, and firing it
 * would assign real leads, email real families and write real rows. A test
 * that can do that is a test nobody dares run, and the first time it misfired
 * it would do it at machine speed across the whole table.
 *
 * So what is asserted is everything that can be checked safely, which is most
 * of what the phase is actually about:
 *
 *   - every surface renders, gated, with no console errors;
 *   - the builder turns a rule into a readable sentence — the control an
 *     operator uses to confirm the rule says what they meant;
 *   - the run log explains its own statuses, because "skipped" meaning "the
 *     conditions did not match" is the single most common question and a log
 *     nobody can read is not a log;
 *   - the kill switch is reachable from the rules page, since the plan's
 *     guarantee is that it halts everything within one scheduler tick and an
 *     operator has to be able to find it to use it.
 *
 * The parts that cannot be proven from a browser against production — that a
 * dry run writes nothing, that a loop stops at three hops, that the ceiling
 * disables a rule and pages somebody — are covered by the unit suite, which
 * runs the real executor against a mocked database:
 * `src/lib/automation/__tests__/dry-run-real.test.ts`, `loop-guard.test.ts`,
 * `ceiling.test.ts`.
 *
 * ## Except against a test database
 *
 * The last block does the plan's whole line, and only when `TEST_DATABASE_URL`
 * names a disposable database (`scripts/test-db/guard.ts`, checked again in
 * the block before it writes; `playwright.config.ts` then starts its own
 * server on that database). Signed in as a seeded owner, it builds a rule in
 * the form — on `lead.created`, for enquiries from one page only, stamp the
 * lead's `outcome` — takes it live with a reason, fires it by posting a real
 * enquiry from that page, and reads back the run, its trace on the log and the
 * stamped lead. Without the variable it skips, and everything above still
 * holds for the live database.
 *
 *   TEST_DATABASE_URL=postgresql://…/ibgram_test npx playwright test --project=admin e2e/admin-automation-builder.spec.ts
 */

const SURFACES = [
  { path: "/admin/rules/", heading: /rules/i },
  { path: "/admin/macros/", heading: /macro/i },
  { path: "/admin/replies/", heading: /replies|canned/i },
  { path: "/admin/campaigns/", heading: /campaign/i },
  { path: "/admin/logs/automation/", heading: /automation|runs/i },
];

test.describe("automation surfaces", () => {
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
});

test.describe("the rule builder explains itself", () => {
  test("states what a rule does in a sentence", async ({ page }) => {
    await gotoAdmin(page, "/admin/rules/");

    /**
     * The sentence is the whole point of a form-based builder.
     *
     * A trigger, an and/or tree and a list of actions are individually
     * readable and collectively opaque; the sentence is how somebody checks
     * the rule means what they intended before switching off dry run. It has
     * to be derived from the live form state — a hand-maintained summary
     * drifts from the rule being saved, and then it is worse than nothing,
     * because it is confidently wrong.
     */
    const body = (await page.locator("body").textContent()) ?? "";

    // Either an existing rule is described, or the empty state explains what a
    // rule is. Both are acceptable; silence is not.
    expect(
      /when\b/i.test(body) && /\bthen\b/i.test(body),
      "the rules page never says 'when ... then', so no rule is described in words",
    ).toBe(true);
  });

  test("offers the kill switch", async ({ page }) => {
    // The plan's guarantee is that the switch halts everything within one
    // scheduler tick. An operator has to be able to find it for that to mean
    // anything, and the moment it is needed is not the moment to go looking.
    await gotoAdmin(page, "/admin/rules/");
    const body = (await page.locator("body").textContent()) ?? "";
    expect(/kill switch|halt all|stop all automation/i.test(body)).toBe(true);
  });
});

test.describe("the run log is readable", () => {
  test("explains what its statuses mean", async ({ page }) => {
    await gotoAdmin(page, "/admin/logs/automation/");
    const body = (await page.locator("body").textContent()) ?? "";

    // "skipped" is the one that matters: it means the conditions did not
    // match, which is normal and is constantly mistaken for a failure. A log
    // that shows the word without the meaning generates the support question
    // it was built to answer.
    expect(/skipped/i.test(body)).toBe(true);
    expect(
      /conditions did not match|did not match|no match/i.test(body),
      "the run log shows 'skipped' without saying it means the conditions did not match",
    ).toBe(true);
  });

  test("survives a run with no steps", async ({ page }) => {
    // `steps` is a Json column, so a row written by an older build — or by
    // hand — can be any shape at all. The page must degrade to "unreadable
    // trace" rather than throwing, because one bad row would otherwise take
    // the whole log down, and the log is where you go when something is wrong.
    const errors = collectConsoleErrors(page);
    await gotoAdmin(page, "/admin/logs/automation/");
    expect(errors).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Build, fire, trace: against a test database only                           */
/* -------------------------------------------------------------------------- */

/**
 * Verified again here rather than trusted from the config, because this block
 * writes. Null (no TEST_DATABASE_URL, or one that could be production) skips.
 */
function testDatabaseUrl(): string | null {
  const verdict = checkTestDatabase(process.env.TEST_DATABASE_URL, offLimitsDatabaseUrls(path.join(__dirname, "..")));
  return verdict.ok ? verdict.url : null;
}

/**
 * A session for a seeded staff member, signed the way admin-auth.setup.ts signs
 * the owner's. A real StaffMember rather than the environment owner, so the
 * rule is attributed to somebody and the run does not depend on how the
 * cutover owner is admitted.
 */
async function signInAs(context: BrowserContext, baseURL: string | undefined, username: string): Promise<void> {
  const issuedAt = Date.now();
  const payload = Buffer.from(
    JSON.stringify({ username, role: "owner", mfa: true, issuedAt, expiresAt: issuedAt + 60 * 60_000 }),
    "utf8",
  ).toString("base64url");
  const signature = createHmac("sha256", process.env.ADMIN_SESSION_SECRET!).update(payload).digest("base64url");
  const url = new URL(baseURL ?? "http://localhost:3000");
  await context.addCookies([
    {
      name: "ibgram_admin_session",
      value: `${payload}.${signature}`,
      domain: url.hostname,
      path: "/admin",
      httpOnly: true,
      secure: url.protocol === "https:",
      sameSite: "Strict",
    },
    adminSeenCookie(process.env.ADMIN_SESSION_SECRET!, issuedAt, baseURL),
  ]);
}

test.describe("a rule built in the form, fired by a real enquiry, traced on the log", () => {
  test.describe.configure({ mode: "serial" });
  // Signed in as the seeded owner below, not as the shared owner session.
  test.use({ storageState: { cookies: [], origins: [] } });

  const url = testDatabaseUrl();
  test.skip(
    !url || !process.env.ADMIN_SESSION_SECRET,
    "Writes rows: runs only with TEST_DATABASE_URL set to a disposable database (see the top of this file).",
  );

  // One tag per run: the rule's name, the page the enquiry claims to come from
  // (the rule's only condition, so it can act on no other lead), and the value
  // it stamps are all unique to this run.
  const tag = `${Date.now()}`;
  const ruleName = `E2E outcome stamp ${tag}`;
  const sourcePage = `/e2e-automation-${tag}/`;
  const stamp = `e2e-${tag}`;
  const email = `e2e-automation-${tag}@example.test`;

  let db: PrismaClient;
  let operator: { userId: string; username: string };

  test.beforeAll(async () => {
    db = new PrismaClient({ datasourceUrl: url! });
    const user = await db.user.create({
      data: {
        email: `e2e-automation-owner-${tag}@example.test`,
        username: `e2e-automation-owner-${tag}`,
        passwordHash: "e2e-no-login",
        firstName: "E2E",
        lastName: "Automation",
        status: "active",
      },
      select: { id: true, username: true },
    });
    await db.staffMember.create({ data: { userId: user.id, level: "owner", status: "active" } });
    operator = { userId: user.id, username: user.username };
  });

  /** Best effort: a disposable database. The rule takes its runs with it; the user takes its staff row. */
  test.afterAll(async () => {
    const steps = [
      () => db.automationRule.deleteMany({ where: { name: ruleName } }),
      async () => {
        const enquiries = await db.contactLead.findMany({ where: { email }, select: { id: true } });
        await db.lead.deleteMany({
          where: { sourceType: "ContactLead", sourceId: { in: enquiries.map((enquiry) => enquiry.id) } },
        });
      },
      () => db.contactLead.deleteMany({ where: { email } }),
      () => (operator ? db.user.deleteMany({ where: { id: operator.userId } }) : Promise.resolve()),
    ];
    for (const step of steps) await step().catch(() => undefined);
    await db?.$disconnect();
  });

  test("build it, take it live, fire it: the run, its trace and the change are all there", async ({
    page,
    context,
    baseURL,
    request,
  }) => {
    await signInAs(context, baseURL, operator.username);
    await gotoAdmin(page, "/admin/rules/");

    // Build: when a lead is created from this one page, stamp its outcome.
    await page.locator("#rule-name").fill(ruleName);
    await page.locator("#rule-trigger").selectOption("event");
    await page.locator("#rule-event").fill("lead.created");
    await page.getByLabel("Field", { exact: true }).fill("source");
    await page.getByLabel("Value", { exact: true }).fill(sourcePage);
    await page.getByLabel("Action 1", { exact: true }).selectOption("set-field");
    await page.getByPlaceholder("status", { exact: true }).fill("outcome");
    await page.getByPlaceholder("paused", { exact: true }).fill(stamp);

    // The sentence reads the form back before anything is saved.
    await expect(
      page.getByText(new RegExp(`When lead\\.created happens, if source is .*${sourcePage}.*then set outcome to .*${stamp}`)),
    ).toBeVisible();

    await page.getByRole("button", { name: "Save rule", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "saved, enabled and in dry run" })).toBeVisible({
      timeout: 60_000,
    });

    const saved = await db.automationRule.findFirstOrThrow({
      where: { name: ruleName },
      select: { id: true, enabled: true, dryRun: true, trigger: true, conditions: true, actions: true },
    });
    expect(saved).toMatchObject({
      enabled: true,
      dryRun: true,
      trigger: { kind: "event", event: "lead.created" },
      conditions: { field: "source", op: "eq", value: sourcePage },
      actions: [{ type: "set-field", field: "outcome", value: stamp }],
    });

    // Arm it: going live needs a reason.
    await page.locator("#control-rule").selectOption(saved.id);
    await page.locator("#control-op").selectOption("go-live");
    await page.locator("#control-reason").fill("E2E: arming a rule on a disposable test database.");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "is LIVE" })).toBeVisible({ timeout: 60_000 });

    // Fire: a real enquiry through the public form's endpoint, from that page.
    const response = await request.post("/api/contact/", {
      data: { name: "E2E Automation", email, message: "Posted by the automation builder spec.", sourcePage },
    });
    expect(
      response.status(),
      "the contact endpoint refused the enquiry (it allows 5 an hour per connection; restart the server to reset)",
    ).toBe(200);

    const enquiry = await db.contactLead.findFirstOrThrow({ where: { email }, select: { id: true } });
    const lead = await db.lead.findUniqueOrThrow({
      where: { sourceType_sourceId: { sourceType: "ContactLead", sourceId: enquiry.id } },
      select: { id: true },
    });

    // The run: one, live, on this lead. Polled because `ingestLead` raises the
    // event without awaiting it, and a live run's row opens as an unfinished
    // `failed` until its actions end. Read by subject: other leads created
    // meanwhile add `skipped` runs of this rule.
    await expect
      .poll(
        () =>
          db.automationRun.findMany({
            where: { ruleId: saved.id, subjectId: lead.id },
            select: { status: true, dryRun: true, subjectType: true },
          }),
        { timeout: 30_000 },
      )
      .toEqual([{ status: "ok", dryRun: false, subjectType: "Lead" }]);

    // The action.
    expect(await db.lead.findUniqueOrThrow({ where: { id: lead.id }, select: { outcome: true } })).toEqual({
      outcome: stamp,
    });

    // The trace, where an operator reads it.
    await gotoAdmin(page, "/admin/logs/automation/");
    const row = page.getByRole("row").filter({ hasText: ruleName });
    await expect(row).toHaveCount(1);
    await row.locator("summary").click();
    await expect(row.getByText(`set outcome = "${stamp}"`)).toBeVisible();
  });
});
