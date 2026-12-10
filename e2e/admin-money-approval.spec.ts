// Was money-approval.spec.ts (the name docs/adminplan.md uses). Prefixed admin- so the
// signed-in `admin` project runs it: unprefixed, it fell to `public` and
// every test timed out on the login redirect. See admin-webhook-replay.spec.ts.
import { createHmac } from "node:crypto";
import path from "node:path";

import { expect, test, type BrowserContext } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

import { checkTestDatabase, offLimitsDatabaseUrls } from "../scripts/test-db/guard";
import { adminSeenCookie, collectConsoleErrors, gotoAdmin } from "./helpers";

/**
 * Money decisions need a typed reason.
 *
 * Named by the Phase 5 plan, which asks this spec to prove: "refund without a
 * typed reason is refused; with one, succeeds and logs."
 *
 * It does NOT issue a real refund. This suite runs against the live production
 * database and a real Razorpay account — a test that actually moved money
 * would be a test nobody dares run, and the first time it misfired it would
 * take real rupees out of a real customer's order.
 *
 * So what is asserted is the CONTROL, which is the thing the phase is about:
 * the confirm button stays disabled until a reason of the required length is
 * typed. That is the same guarantee, checked at the point where it can be
 * checked safely. The server side — that `requireConfirmed` refuses a short
 * reason, that a requester cannot approve their own refund, that approving an
 * unverifiable payout is impossible — is covered by unit tests, which can
 * call those actions with crafted input and assert the refusal.
 *
 * ## Except against a test database
 *
 * The last block does submit, and only when `TEST_DATABASE_URL` names a
 * disposable database (`scripts/test-db/guard.ts`, checked again in the block
 * before it writes; `playwright.config.ts` then starts its own server on that
 * database). It seeds a paid off-platform payment with a refund requested by
 * one staff member, signs in as a second, and proves the plan's line end to
 * end: with no reason, or one too short, the confirm stays shut and the
 * database is untouched; with one, the refund is approved by that person and
 * the audit row carries the reason. Off-platform so that no gateway is ever
 * called: the settlement stops at "send it by hand". Without the variable it
 * skips, and everything above still holds for the live database.
 *
 *   TEST_DATABASE_URL=postgresql://…/ibgram_test npx playwright test --project=admin e2e/admin-money-approval.spec.ts
 */

test.describe("the money screens render", () => {
  for (const [name, route] of [
    ["Approvals", "/admin/approvals"],
    ["Refunds", "/admin/refunds"],
    ["Payouts", "/admin/payouts"],
    ["Packages", "/admin/packages"],
    ["Invoices", "/admin/invoices"],
    ["Reconciliation", "/admin/reconciliation"],
    ["Finance insights", "/admin/finance"],
    ["Commission rules", "/admin/system/commission"],
  ] as const) {
    test(`${name} renders with no console errors`, async ({ page }) => {
      const errors = collectConsoleErrors(page);
      await gotoAdmin(page, route);

      // Something recognisable drew, and nothing threw on the way.
      await expect(page.locator("h1")).toBeVisible();
      expect(errors, `${route} logged console errors`).toEqual([]);
      // The empty-money-screen bug this console has shipped before.
      await expect(page.getByText(/NaN/)).toHaveCount(0);
      // A Decimal rendered by accident instead of formatted.
      await expect(page.getByText(/\[object Object\]/)).toHaveCount(0);
    });
  }
});

test.describe("a refund cannot be approved without a typed reason", () => {
  test("the confirm stays disabled until a long enough reason is written", async ({ page }) => {
    await gotoAdmin(page, "/admin/refunds");

    const approve = page.getByRole("button", { name: /^Approve$/ });
    test.skip((await approve.count()) === 0, "No refund is awaiting approval right now.");

    await approve.first().click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-modal", "true");

    const confirm = dialog.getByRole("button", { name: /Approve refund/i });

    // Nothing typed: refused.
    await expect(confirm).toBeDisabled();

    // Too short to be a reason. The server enforces eight characters; the
    // client must agree, or the operator types something, is accepted, and
    // meets an unexplained failure.
    await dialog.getByRole("textbox").first().fill("ok");
    await expect(confirm).toBeDisabled();

    // A real reason: now allowed.
    await dialog.getByRole("textbox").first().fill("Student cancelled before the first session.");
    await expect(confirm).toBeEnabled();

    // Cancel. This spec proves the gate, it does not move money.
    await dialog.getByRole("button", { name: /Cancel/i }).click();
    await expect(dialog).toBeHidden();
  });

  test("Escape closes the dialog without deciding anything", async ({ page }) => {
    await gotoAdmin(page, "/admin/refunds");

    const approve = page.getByRole("button", { name: /^Approve$/ });
    test.skip((await approve.count()) === 0, "No refund is awaiting approval right now.");

    await approve.first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("textbox").first()).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
});

test.describe("the approvals queue is the one place money decisions are made", () => {
  test("lists what is waiting, or says plainly that nothing is", async ({ page }) => {
    await gotoAdmin(page, "/admin/approvals");

    const rows = page.getByRole("row");
    const count = await rows.count();
    if (count <= 1) {
      // An empty queue must explain itself. A blank card is indistinguishable
      // from a page that failed to load its data.
      await expect(page.getByText(/nothing|no .*(approval|waiting|pending)/i).first()).toBeVisible();
    }
  });

  test("every money action on the queue asks before it acts", async ({ page }) => {
    await gotoAdmin(page, "/admin/approvals");

    const act = page.getByRole("button", { name: /Approve|Decline/ });
    test.skip((await act.count()) === 0, "Nothing is awaiting a decision right now.");

    await act.first().click();
    // The control the whole phase exists for: no money decision fires from a
    // single click.
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
  });
});

test.describe("payouts refuse to be approved on figures that do not add up", () => {
  test("a statement shows its own gross, commission and net", async ({ page }) => {
    await gotoAdmin(page, "/admin/payouts");

    const table = page.getByRole("table");
    if ((await table.count()) === 0) return;

    // A payout statement a tutor cannot check is a payout statement they will
    // dispute. All three figures are on screen, not just the net.
    for (const header of [/gross/i, /commission/i, /net/i]) {
      await expect(page.getByRole("columnheader", { name: header }).first()).toBeVisible();
    }
  });
});

test.describe("reconciliation reports its mismatches rather than hiding them", () => {
  test("shows the mismatch queue or says the queue is clear", async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await gotoAdmin(page, "/admin/reconciliation");

    await expect(page.locator("h1")).toBeVisible();
    // Either state is correct; silence is not.
    const hasOutcome = await page
      .getByText(/mismatch|reconcil|no settlement|nothing to resolve|import/i)
      .first()
      .count();
    expect(hasOutcome).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Deciding one, against a test database only                                 */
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
 * the owner's. The approver must be a real StaffMember: the environment owner
 * has no staff row, and `approveRefundAction` refuses an approval it cannot
 * attribute to one.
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

type RefundSeed = {
  userIds: string[];
  approver: { userId: string; staffId: string; username: string };
  paymentId: string;
  refundId: string;
  orderId: string;
};

/**
 * A paid OFF-PLATFORM payment, and a refund on it requested by somebody other
 * than the approver. With no Razorpay payment id, `settleApproved` stops at
 * "send it by hand" instead of calling the gateway, so approving it moves no
 * money even where `.env` holds live Razorpay keys.
 */
async function seedRequestedRefund(db: PrismaClient): Promise<RefundSeed> {
  const tag = `${Date.now()}`;
  const staff = async (role: string, level: "lead" | "owner") => {
    const user = await db.user.create({
      data: {
        email: `e2e-refund-${role}-${tag}@example.test`,
        username: `e2e-refund-${role}-${tag}`,
        passwordHash: "e2e-no-login",
        firstName: "E2E",
        lastName: role,
        status: "active",
      },
      select: { id: true, username: true },
    });
    const member = await db.staffMember.create({
      data: { userId: user.id, level, status: "active" },
      select: { id: true },
    });
    return { userId: user.id, staffId: member.id, username: user.username };
  };
  const requester = await staff("requester", "lead");
  const approver = await staff("approver", "owner");

  const orderId = `e2e_refund_${tag}`;
  const payment = await db.payment.create({
    data: {
      orderId,
      status: "paid",
      amount: "5000.00",
      currency: "INR",
      customerName: "E2E Refund Family",
      customerEmail: `e2e-refund-payer-${tag}@example.test`,
      customerPhone: "0000000000",
      paymentMethod: "bank_transfer",
      paidAt: new Date(),
    },
    select: { id: true },
  });
  const refund = await db.refund.create({
    data: {
      paymentId: payment.id,
      amount: "1500.00",
      currency: "INR",
      reason: "E2E: the family cancelled before the first class.",
      requestedById: requester.staffId,
      status: "requested",
    },
    select: { id: true },
  });

  return { userIds: [requester.userId, approver.userId], approver, paymentId: payment.id, refundId: refund.id, orderId };
}

/** Best effort: a disposable database, so a failed step is not a failed test. The payment takes its refund with it. */
async function removeRefundSeed(db: PrismaClient, seed: RefundSeed): Promise<void> {
  const steps = [
    () => db.payment.deleteMany({ where: { id: seed.paymentId } }),
    () => db.user.deleteMany({ where: { id: { in: seed.userIds } } }),
  ];
  for (const step of steps) await step().catch(() => undefined);
}

test.describe("a seeded refund: refused without a reason, approved and logged with one", () => {
  test.describe.configure({ mode: "serial" });
  // Signed in as the seeded approver below, not as the shared owner session.
  test.use({ storageState: { cookies: [], origins: [] } });

  const url = testDatabaseUrl();
  test.skip(
    !url || !process.env.ADMIN_SESSION_SECRET,
    "Writes rows: runs only with TEST_DATABASE_URL set to a disposable database (see the top of this file).",
  );

  let db: PrismaClient;
  let seed: RefundSeed;

  test.beforeAll(async () => {
    db = new PrismaClient({ datasourceUrl: url! });
    seed = await seedRequestedRefund(db);
  });

  test.afterAll(async () => {
    if (seed) await removeRefundSeed(db, seed);
    await db?.$disconnect();
  });

  test("nothing is written until a reason is typed; then the approval and its reason are on the record", async ({
    page,
    context,
    baseURL,
  }) => {
    await signInAs(context, baseURL, seed.approver.username);
    await gotoAdmin(page, "/admin/refunds/");

    const row = page.getByRole("row").filter({ hasText: seed.orderId });
    await row.getByRole("button", { name: "Approve", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: /Approve refund/i });
    const reasonBox = dialog.getByRole("textbox").first();

    // No reason, then one too short to be a reason: refused, and refused means
    // nothing reached the database.
    await expect(confirm).toBeDisabled();
    await reasonBox.fill("ok");
    await expect(confirm).toBeDisabled();
    expect(await db.refund.findUniqueOrThrow({ where: { id: seed.refundId }, select: { status: true } })).toEqual({
      status: "requested",
    });
    expect(await db.auditLog.count({ where: { action: "refund.approve", entityId: seed.refundId } })).toBe(0);

    const reason = "E2E: the family cancelled before the first class was held.";
    await reasonBox.fill(reason);
    await confirm.click();

    // Approved; the settlement stops where an off-platform refund must, at a person.
    await expect(row.getByRole("status")).toContainText(/Approved, but not settled yet/, { timeout: 60_000 });
    await expect(dialog).toBeHidden();

    const refund = await db.refund.findUniqueOrThrow({
      where: { id: seed.refundId },
      select: { status: true, approvedById: true, approvedAt: true, gatewayRefundId: true, settledAt: true, failureReason: true },
    });
    expect(refund).toMatchObject({
      status: "approved",
      approvedById: seed.approver.staffId,
      gatewayRefundId: null,
      settledAt: null,
    });
    expect(refund.approvedAt).not.toBeNull();
    expect(refund.failureReason).toMatch(/never went through Razorpay/);

    // The decision is logged once, against the approver, with the words they typed.
    const logged = await db.auditLog.findMany({
      where: { action: "refund.approve", entityType: "Refund", entityId: seed.refundId },
      select: { actorId: true, metadata: true },
    });
    expect(logged).toHaveLength(1);
    expect(logged[0]!.actorId).toBe(seed.approver.userId);
    expect(logged[0]!.metadata).toMatchObject({ reason, actorUsername: seed.approver.username });
  });
});
