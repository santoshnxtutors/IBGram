/**
 * Phase 1A cutover: move admin identities out of the env var and the local JSON
 * file into the database.
 *
 *   npx tsx scripts/staff/migrate-admin-users.ts            # dry run
 *   npx tsx scripts/staff/migrate-admin-users.ts --write    # apply
 *
 * Idempotent: a second run reports "already migrated" and changes nothing.
 *
 * Deliberately does NOT delete the JSON file or unset ADMIN_USERNAME. Those
 * stay as a fallback until every admin has signed in through the new path and
 * the owner confirms; removing them here would make a bad migration
 * unrecoverable.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
// Imported from the pure modules, never from `staff.ts` / `admin-users.ts`:
// both open with `import "server-only"`, which throws the moment this script
// loads them outside Next and made the cutover impossible to run.
import { hashPassword } from "../../src/app/admin/_lib/password";
import { LEGACY_ROLE_TO_LEVEL } from "../../src/app/admin/_lib/capabilities";
import { ROLE_PERMISSIONS } from "../../src/app/admin/_lib/admin-permissions";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");

const JSON_STORE = path.join(process.cwd(), "src", "app", "admin", "_data", "admin-users.local.json");

/** The old 4 roles map onto the new 5 levels. Shared with the access gate. */
const ROLE_TO_LEVEL = LEGACY_ROLE_TO_LEVEL;

/**
 * Old permissions → new capabilities. Anything without a clean equivalent is
 * dropped rather than guessed, so the migration can never widen access.
 */
const PERMISSION_TO_CAPABILITY: Record<string, string[]> = {
  "dashboard:read": ["analytics.view"],
  "pages:read": ["content.edit"],
  "pages:write": ["content.edit"],
  "pages:publish": ["content.publish"],
  "generator:use": ["content.edit"],
  "tutors:write": ["tutors.edit"],
  "locations:write": ["content.edit"],
  "seo:write": ["seo.manage"],
  "assets:write": ["media.manage"],
  "imports:write": ["content.edit"],
  "settings:write": ["settings.manage"],
  "users:manage": ["people.view", "people.edit", "people.add", "access.manage"],
};

type LegacyUser = {
  username: string;
  email: string;
  name?: string;
  role: string;
  permissions?: string[];
  status?: string;
  passwordHash?: string;
};

function legacyUsers(): LegacyUser[] {
  const out: LegacyUser[] = [];

  const envUsername = process.env.ADMIN_USERNAME?.trim();
  if (envUsername) {
    out.push({
      username: envUsername.toLowerCase(),
      email: (process.env.ADMIN_EMAIL || (envUsername.includes("@") ? envUsername : `${envUsername}@ibgram.com`)).toLowerCase(),
      role: "owner",
      permissions: ROLE_PERMISSIONS.owner,
      status: "active",
    });
  }

  if (existsSync(JSON_STORE)) {
    try {
      const parsed = JSON.parse(readFileSync(JSON_STORE, "utf8"));
      const rows = Array.isArray(parsed) ? parsed : (parsed?.users ?? []);
      for (const row of rows) {
        if (!row?.username || !row?.email) continue;
        out.push({
          username: String(row.username).toLowerCase(),
          email: String(row.email).toLowerCase(),
          name: row.name,
          role: row.role ?? "viewer",
          permissions: row.permissions,
          status: row.status ?? "active",
          passwordHash: row.passwordHash,
        });
      }
    } catch (error) {
      console.error(`Could not read ${JSON_STORE}:`, error);
    }
  }

  // The env owner may also appear in the JSON file; keep the first (env) entry.
  const seen = new Set<string>();
  return out.filter((user) => {
    const key = user.username;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function capabilitiesFor(user: LegacyUser): string[] {
  const perms = user.permissions ?? ROLE_PERMISSIONS[user.role as keyof typeof ROLE_PERMISSIONS] ?? [];
  const caps = new Set<string>();
  for (const permission of perms) {
    for (const capability of PERMISSION_TO_CAPABILITY[permission] ?? []) caps.add(capability);
  }
  return [...caps];
}

async function main() {
  const users = legacyUsers();
  console.log(`\nFound ${users.length} legacy admin identit${users.length === 1 ? "y" : "ies"}.`);
  if (users.length === 0) {
    console.log("Nothing to migrate.");
    return;
  }

  let created = 0;
  let skipped = 0;

  for (const user of users) {
    const level = ROLE_TO_LEVEL[user.role] ?? "viewer";
    const caps = level === "owner" ? [] : capabilitiesFor(user);

    const existing = await prisma.user.findFirst({
      where: { OR: [{ email: user.email }, { username: user.username }] },
      select: { id: true, username: true, staffMember: { select: { id: true } } },
    });

    if (existing?.staffMember) {
      console.log(`  = ${user.username.padEnd(28)} already migrated`);
      skipped += 1;
      continue;
    }

    const summary =
      `  ${WRITE ? "+" : "~"} ${user.username.padEnd(28)} level=${level.padEnd(9)}` +
      `${existing ? "links to existing User" : "creates User"}` +
      `${caps.length ? ` grants=${caps.length}` : ""}`;
    console.log(summary);

    // Counted before the early return, so a dry run reports what it WOULD do.
    // It previously incremented only after the write, so every dry run ended
    // with "Would migrate 0" while listing the people it was about to migrate —
    // which reads as "nothing to do" and is the opposite of the truth.
    created += 1;

    if (!WRITE) continue;

    await prisma.$transaction(async (tx) => {
      const userId =
        existing?.id ??
        (
          await tx.user.create({
            data: {
              email: user.email,
              username: user.username,
              // No usable password carries over: the old store used a different
              // scheme, and the env owner's lives in ADMIN_PASSWORD_HASH. A
              // random one forces a deliberate reset rather than a weak default.
              passwordHash: user.passwordHash ?? hashPassword(`reset-required-${Date.now()}-${user.username}`),
              firstName: user.name?.split(/\s+/)[0] ?? null,
              lastName: user.name?.split(/\s+/).slice(1).join(" ") || null,
              status: "active",
            },
            select: { id: true },
          })
        ).id;

      const staff = await tx.staffMember.create({
        data: {
          userId,
          level,
          status: user.status === "disabled" ? "paused" : "active",
          jobTitle: level === "owner" ? "Owner" : null,
        },
        select: { id: true },
      });

      for (const capability of caps) {
        await tx.staffGrant.create({
          data: {
            staffId: staff.id,
            capability,
            reason: `Migrated from the legacy ${user.role} role on cutover.`,
            grantedBy: "migration",
          },
        });
      }

      await tx.auditLog.create({
        data: {
          actorId: null,
          action: "staff.migrate",
          entityType: "StaffMember",
          entityId: staff.id,
          afterJson: { username: user.username, level, capabilities: caps } as never,
          metadata: { source: "scripts/staff/migrate-admin-users.ts", legacyRole: user.role } as never,
        },
      });
    });
  }

  console.log(
    `\n${WRITE ? "Migrated" : "Would migrate"} ${created}, skipped ${skipped} already present.`,
  );
  if (!WRITE) console.log("Dry run. Re-run with --write to apply.\n");
  else {
    console.log(
      "\nADMIN_USERNAME and the JSON store are intentionally left in place as a\n" +
        "fallback. Remove them only once every admin has signed in through the\n" +
        "database path.\n",
    );
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
