/**
 * The guardian-request cap's lock, against a real Postgres.
 *
 * Collected only by `vitest.integration.config.ts`, and only with
 * TEST_DATABASE_URL set (`scripts/test-db/guard.ts` refuses anything that
 * could be production). `__tests__/guardian-consent.test.ts` models the lock;
 * this shows Postgres holds it: a request made while a booking's transaction
 * has written the day's fifth request, and not yet committed, waits for that
 * commit and is then refused. Without the lock it reads "four today", because
 * the uncommitted row is invisible to it, and sends a sixth email.
 *
 * Its own student, removed afterwards.
 */
import { randomUUID } from "node:crypto";

import { afterAll, expect, it, vi } from "vitest";

import { prisma } from "@/lib/db";

import { recordGuardianRequest, requestGuardianConsent } from "./guardian-consent";

vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: vi.fn(async () => ({ ok: true })) }));

const student = `itest-${randomUUID().slice(0, 8)}-guardian-cap`;

afterAll(async () => {
  await prisma.consentRecord.deleteMany({ where: { userId: student } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: student } }).catch(() => undefined);
  await prisma.$disconnect();
});

it("refuses a request that arrives while a booking holds the day's fifth, and writes no sixth", async () => {
  const now = new Date();
  await prisma.user.create({ data: { id: student, email: `${student}@example.test`, username: student, passwordHash: "x" } });
  await prisma.consentRecord.createMany({
    data: [1, 2, 3, 4].map((hour) => ({
      userId: student,
      kind: "parent-for-minor",
      granted: true,
      statement: "Asked for on the demo booking sheet (integration test).",
      confirmTokenHash: `${student}-${hour}`,
      createdAt: new Date(now.getTime() - hour * 60 * 60_000),
    })),
  });
  const input = { studentId: student, studentName: "Asha", guardianEmail: `${student}@example.test`, now };

  let second: Promise<boolean | null> | undefined;
  const first = await prisma.$transaction(
    async (tx) => {
      const token = await recordGuardianRequest(tx, input);
      // The request path starts now, while this booking still holds the lock.
      // Not awaited in here: it waits for this commit.
      second = requestGuardianConsent(input);
      await tx.$executeRaw`SELECT pg_sleep(0.3)`;
      return token;
    },
    { timeout: 10_000 },
  );

  expect(first).not.toBeNull();
  expect(await second).toBeNull();
  expect(await prisma.consentRecord.count({ where: { userId: student, confirmTokenHash: { not: null } } })).toBe(5);
});
