import { createHmac } from "node:crypto";
import path from "node:path";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

import { checkTestDatabase, offLimitsDatabaseUrls } from "../scripts/test-db/guard";
import { adminSeenCookie, gotoAdmin } from "./helpers";

/**
 * The access hierarchy in a real browser, against seeded staff:
 *
 *   - a Super Admin (L0) renames a role and the people holding it show the new name;
 *   - a Manager (L2) gets the access editor for their own report, and a refusal
 *     sentence for someone outside their team;
 *   - an Executive whose record reach is "own" sees only their own leads;
 *   - only an L0 reaches the new-role page.
 *
 * Writes rows, so it runs only with TEST_DATABASE_URL set to a disposable
 * database (scripts/test-db/guard.ts), like admin-money-approval.spec.ts.
 */

function testDatabaseUrl(): string | null {
  const verdict = checkTestDatabase(process.env.TEST_DATABASE_URL, offLimitsDatabaseUrls(path.join(__dirname, "..")));
  return verdict.ok ? verdict.url : null;
}

/** A session for a seeded staff member, signed the way admin-auth.setup.ts signs the owner's. */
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

/** Click a button that opens the reason dialog, give the reason, confirm. */
async function confirmWithReason(page: Page, opener: string, confirm: string, reason: string): Promise<void> {
  await page.getByRole("button", { name: opener, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").first().fill(reason);
  await dialog.getByRole("button", { name: confirm, exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

test.describe("the access hierarchy", () => {
  test.describe.configure({ mode: "serial" });
  test.use({ storageState: { cookies: [], origins: [] } });

  const url = testDatabaseUrl();
  test.skip(
    !url || !process.env.ADMIN_SESSION_SECRET,
    "Writes rows: runs only with TEST_DATABASE_URL set to a disposable database.",
  );

  const tag = `e2e-access-${Date.now()}`;
  let db: PrismaClient;
  const staff: Record<string, { userId: string; staffId: string; username: string }> = {};
  let roleId = "";
  let managerRoleId = "";

  test.beforeAll(async () => {
    db = new PrismaClient({ datasourceUrl: url! });
    roleId = (
      await db.accessRole.create({
        data: { name: `${tag} Admissions`, capabilities: ["people.view", "leads.view", "leads.manage"] },
        select: { id: true },
      })
    ).id;
    managerRoleId = (
      await db.accessRole.create({
        data: { name: `${tag} Team lead`, capabilities: ["people.view", "people.edit", "access.manage", "leads.view"] },
        select: { id: true },
      })
    ).id;

    const add = async (
      key: string,
      level: "owner" | "manager" | "operator",
      extra: { roleId?: string; dataReach?: string; reportsTo?: string } = {},
    ) => {
      const username = `${tag}-${key}`;
      const user = await db.user.create({
        data: {
          email: `${username}@example.test`,
          username,
          passwordHash: "e2e-no-login",
          firstName: "E2E",
          lastName: key,
          status: "active",
        },
        select: { id: true },
      });
      const member = await db.staffMember.create({
        data: {
          userId: user.id,
          level,
          status: "active",
          roleId: extra.roleId ?? null,
          dataReach: extra.dataReach ?? "all",
          reportsToId: extra.reportsTo ? staff[extra.reportsTo]!.staffId : null,
        },
        select: { id: true },
      });
      staff[key] = { userId: user.id, staffId: member.id, username };
    };
    await add("owner", "owner");
    await add("manager", "manager", { roleId: managerRoleId, dataReach: "team", reportsTo: "owner" });
    await add("mine", "operator", { roleId, dataReach: "own", reportsTo: "manager" });
    await add("stranger", "operator", { roleId, dataReach: "own" });

    for (const key of ["mine", "stranger"]) {
      await db.lead.create({
        data: { sourceType: "e2e", sourceId: `${tag}-${key}`, subject: `${tag}-${key}`, ownerId: staff[key]!.staffId },
      });
    }
  });

  test.afterAll(async () => {
    if (!db) return;
    // Best effort, roles first: a disposable database, so a failed step is not a failed test.
    const steps = [
      () => db.accessRole.deleteMany({ where: { name: { startsWith: tag } } }),
      () => db.lead.deleteMany({ where: { sourceType: "e2e", sourceId: { startsWith: tag } } }),
      () => db.user.deleteMany({ where: { username: { startsWith: tag } } }),
    ];
    for (const step of steps) await step().catch(() => undefined);
    await db.$disconnect();
  });

  test("an Executive with 'own' reach sees only their own leads", async ({ page, context, baseURL }) => {
    await signInAs(context, baseURL, staff.mine!.username);
    // The console notices freshly seeded roles within a minute (role-columns.ts), so poll.
    await expect(async () => {
      await gotoAdmin(page, "/admin/demand/");
      await expect(page.getByText(`${tag}-mine`, { exact: true })).toBeVisible({ timeout: 5_000 });
      await expect(page.getByText(`${tag}-stranger`, { exact: true })).toHaveCount(0);
    }).toPass({ timeout: 120_000, intervals: [5_000] });
  });

  test("a Manager edits their own report's access, and is refused for anyone else", async ({ page, context, baseURL }) => {
    await signInAs(context, baseURL, staff.manager!.username);

    await gotoAdmin(page, `/admin/people/${staff.mine!.staffId}/`);
    await expect(page.getByRole("button", { name: "Change level", exact: true })).toBeVisible();

    await gotoAdmin(page, `/admin/people/${staff.stranger!.staffId}/`);
    await expect(page.getByText(/only manage people in your own team/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Change level", exact: true })).toHaveCount(0);
  });

  test("only a Super Admin reaches the new-role page", async ({ page, context, baseURL }) => {
    await signInAs(context, baseURL, staff.manager!.username);
    const response = await page.goto("/admin/system/roles/new/");
    expect(response?.status()).toBe(404);
  });

  test("a Super Admin renames a role, and the people holding it show the new name", async ({ page, context, baseURL }) => {
    await signInAs(context, baseURL, staff.owner!.username);
    const renamed = `${tag} Admissions Desk`;

    await gotoAdmin(page, `/admin/system/roles/${roleId}/`);
    await page.getByLabel("Role name").fill(renamed);
    await confirmWithReason(page, "Save role", "Save role", "E2E: clearer name for the admissions desk.");

    await expect.poll(async () => (await db.accessRole.findUnique({ where: { id: roleId }, select: { name: true } }))?.name).toBe(renamed);
    const audit = await db.auditLog.findFirst({
      where: { entityType: "AccessRole", entityId: roleId },
      orderBy: { createdAt: "desc" },
      select: { metadata: true },
    });
    expect((audit?.metadata as { reason?: string } | null)?.reason).toBe("E2E: clearer name for the admissions desk.");

    await gotoAdmin(page, `/admin/people/${staff.stranger!.staffId}/`);
    await expect(page.getByText(renamed).first()).toBeVisible();
  });
});
