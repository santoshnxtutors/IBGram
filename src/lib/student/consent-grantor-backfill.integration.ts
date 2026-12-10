/**
 * phase16/010, the consent grantor backfill, against a real Postgres.
 *
 * Collected only by `vitest.integration.config.ts`, and only with
 * TEST_DATABASE_URL set (`scripts/test-db/guard.ts` refuses anything that
 * could be production). `__tests__/consent-grantor-backfill.test.ts` can only
 * read the SQL; this runs it, twice, split the way `scripts/migrate-all.mjs`
 * splits it, on a schema `prisma db push` built.
 *
 * Everything happens inside one transaction that is rolled back, so the shared
 * test database is left as it was found and `_migration_log` is never touched.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, expect, it } from "vitest";

import { prisma } from "@/lib/db";

/**
 * The migration runner's own splitter, lifted from its source rather than
 * imported: `migrate-all.mjs` loads `.env` (production) at module scope.
 */
function statements(sql: string): string[] {
  const source = readFileSync(path.join(process.cwd(), "scripts", "migrate-all.mjs"), "utf8");
  const start = source.indexOf("export function statements(sql)");
  const end = source.indexOf("const DESTRUCTIVE");
  if (start < 0 || end < start) throw new Error("migrate-all.mjs: statements() moved; update this test.");
  const body = source.slice(start, end).replace(/^export /, "");
  return (new Function(`${body}; return statements;`)() as (sql: string) => string[])(sql);
}

const run = randomUUID().slice(0, 8);
const tag = (name: string) => `itest-${run}-${name}`;
const ours = { id: { startsWith: `itest-${run}-` } };

afterAll(async () => {
  // The transaction below is rolled back, so this should find nothing. It runs
  // anyway, each table on its own, so no failure part-way can leave rows behind.
  const steps = [
    () => prisma.auditLog.deleteMany({ where: ours }),
    () => prisma.consentRecord.deleteMany({ where: ours }),
    () => prisma.studentMerge.deleteMany({ where: ours }),
    () => prisma.user.deleteMany({ where: ours }),
  ];
  for (const step of steps) await step().catch(() => undefined);
  await prisma.$disconnect();
});

it("gives each staff-recorded parental grant its grantor, the cutover owner's and merged accounts' too, and changes nothing the second time", async () => {
  const file = path.join(process.cwd(), "database", "migrations", "phase16", "010-consent-grantor-backfill.sql");
  const parts = statements(readFileSync(file, "utf8"));
  expect(parts).toHaveLength(1);

  const at = new Date("2026-11-20T10:00:00.000Z");
  const statement = `I agree on behalf of my child (${tag("wording")}).`;
  const users = {
    staff: tag("u-staff"),
    plain: tag("u-plain"),
    env: tag("u-env"),
    blank: tag("u-blank"),
    survivor: tag("u-survivor"),
    tick: tag("u-tick"),
    refused: tag("u-refused"),
  };
  // `recordConsent` as the env cutover owner: `staff.userId` is "env:" + this.
  const owner = tag("owner");
  const ROLLBACK = new Error("rollback");
  const passes: Array<{ changed: number; grantors: Record<string, string | null> }> = [];

  await expect(
    prisma.$transaction(
      async (tx) => {
        await tx.user.createMany({
          data: Object.values(users).map((id) => ({ id, email: `${id}@example.test`, username: id, passwordHash: "x" })),
        });

        /** A parental consent on `userId`, and the `consent.record` row `recordConsent` writes with it. */
        const recorded = async (
          key: string,
          userId: string,
          audit: { actorId: string | null; actorUsername: string; recordedOn?: string } | null,
          granted = true,
        ) => {
          await tx.consentRecord.create({
            data: { id: tag(`c-${key}`), userId, kind: "parent-for-minor", granted, statement, createdAt: at },
          });
          if (!audit) return;
          await tx.auditLog.create({
            data: {
              id: tag(`a-${key}`),
              actorId: audit.actorId,
              action: "consent.record",
              entityType: "ConsentRecord",
              afterJson: { kind: "parent-for-minor", granted, statement, familyId: null, userId: audit.recordedOn ?? userId },
              metadata: { reason: null, actorUsername: audit.actorUsername, actorLevel: "owner" },
              createdAt: at,
            },
          });
        };

        await recorded("plain", users.plain, { actorId: users.staff, actorUsername: users.staff });
        // The cutover owner has no User row, so the audit row's actor is null.
        await recorded("env", users.env, { actorId: null, actorUsername: owner });
        await recorded("blank", users.blank, { actorId: null, actorUsername: "" });
        // Recorded on `old`; merged into `mid`, then `mid` into `survivor`,
        // and each merge moved the consent along.
        await recorded("merged", users.survivor, { actorId: users.staff, actorUsername: users.staff, recordedOn: tag("u-old") });
        await tx.studentMerge.createMany({
          data: [
            { id: tag("m-1"), mergedId: tag("u-old"), survivorId: tag("u-mid"), movedCounts: { consents: 1 }, actorStaffId: "itest", reason: "itest" },
            { id: tag("m-2"), mergedId: tag("u-mid"), survivorId: users.survivor, movedCounts: { consents: 1 }, actorStaffId: "itest", reason: "itest" },
          ],
        });
        // The student's own tick: no audit row, so no grantor, which is the point.
        await recorded("tick", users.tick, null);
        // A refusal is not a grant; the gate counts it whoever recorded it.
        await recorded("refused", users.refused, { actorId: users.staff, actorUsername: users.staff }, false);

        const keys = ["plain", "env", "blank", "merged", "tick", "refused"];
        const grantors = async () => {
          const rows = await tx.consentRecord.findMany({
            where: { id: { in: keys.map((key) => tag(`c-${key}`)) } },
            select: { id: true, grantedByUserId: true },
          });
          return Object.fromEntries(keys.map((key) => [key, rows.find((row) => row.id === tag(`c-${key}`))?.grantedByUserId ?? null]));
        };

        for (let pass = 0; pass < 2; pass++) {
          let changed = 0;
          for (const sql of parts) changed += await tx.$executeRawUnsafe(sql);
          passes.push({ changed, grantors: await grantors() });
        }
        throw ROLLBACK;
      },
      { timeout: 60_000 },
    ),
  ).rejects.toBe(ROLLBACK);

  expect(passes[0]?.grantors).toEqual({
    plain: users.staff,
    env: `env:${owner}`,
    blank: null,
    merged: users.staff,
    tick: null,
    refused: null,
  });
  // Idempotent: the second run finds nothing left to fill, anywhere.
  expect(passes[1]?.changed).toBe(0);
  expect(passes[1]?.grantors).toEqual(passes[0]?.grantors);
  // Rolled back: nothing this test wrote stayed behind.
  expect(await prisma.user.count({ where: ours })).toBe(0);
});
