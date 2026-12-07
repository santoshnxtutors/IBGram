/**
 * Re-hash the local admin's password with the BACKEND's hasher.
 *
 * `scripts/staff/migrate-admin-users.ts` hashes with the console's own
 * `_lib/password`, but `/admin/api/auth/login` authenticates through the
 * Express backend, which verifies with `@ibgram/authentication` (argon2id).
 * On production both were written by the same path so they agree; on a
 * freshly-pushed local database the migrate script is the only writer, so the
 * two disagree and every admin login is a 401 with correct credentials.
 *
 * Local verification only. Nothing here runs against production.
 */
import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import { hashPassword } from "@ibgram/authentication";

const repo = process.cwd();
const env = fs.readFileSync(path.join(repo, ".env"), "utf8");

function fromEnv(key: string): string {
  const match = new RegExp(`^${key}=(.*)$`, "m").exec(env);
  return match ? match[1]!.trim().replace(/^["']|["']$/g, "") : "";
}

const username = fromEnv("ADMIN_USERNAME");
const password = fromEnv("ADMIN_PASSWORD");

const prisma = new PrismaClient();

async function main(): Promise<void> {
  if (!username || !password) {
    throw new Error("ADMIN_USERNAME / ADMIN_PASSWORD are not both set in .env");
  }

  const hash = await hashPassword(password);
  const updated = await prisma.user.updateMany({
    where: { username },
    data: { passwordHash: hash, status: "active" },
  });

  const row = await prisma.user.findFirst({
    where: { username },
    select: { id: true, username: true, email: true, accountType: true, status: true },
  });

  console.log(`re-hashed ${updated.count} admin user(s)`);
  console.log(`admin: ${row?.username} | ${row?.email} | type=${row?.accountType} | ${row?.status}`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
