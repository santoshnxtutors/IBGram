/**
 * The viewer-level staff member `e2e/admin-access.spec.ts` signs in as: a User
 * named E2E_VIEWER_USERNAME with an active StaffMember at level "viewer" and no
 * grants. Test database only: `scripts/test-db/prepare.ts` runs it when
 * E2E_VIEWER_USERNAME is set, and it checks the database with the same guard.
 *
 * The password hash is unusable on purpose. The spec signs its own session
 * cookie, so nobody ever needs to sign in as this account through the form.
 * Re-runnable: both rows upsert.
 */
import { randomBytes } from "node:crypto";

import { PrismaClient } from "@prisma/client";

import { checkTestDatabase, offLimitsDatabaseUrls } from "./guard";

async function main(): Promise<void> {
  const verdict = checkTestDatabase(process.env.TEST_DATABASE_URL, offLimitsDatabaseUrls());
  if (!verdict.ok) throw new Error(verdict.reason);

  const username = process.env.E2E_VIEWER_USERNAME?.trim();
  if (!username) throw new Error("E2E_VIEWER_USERNAME is not set, so there is no viewer to create.");

  const prisma = new PrismaClient({ datasourceUrl: verdict.url });
  try {
    const user = await prisma.user.upsert({
      where: { username },
      update: { status: "active", deletedAt: null },
      create: {
        username,
        email: `${username}@ibgram.local`,
        passwordHash: `unusable:${randomBytes(24).toString("hex")}`,
        status: "active",
      },
      select: { id: true },
    });
    await prisma.staffMember.upsert({
      where: { userId: user.id },
      update: { level: "viewer", status: "active", offboardedAt: null },
      create: { userId: user.id, level: "viewer", status: "active" },
    });
    console.log(`E2E viewer "${username}" is ready.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
