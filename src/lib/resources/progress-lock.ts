import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";

/**
 * One learner's JSON state on a product, read, decided and written under a row
 * lock, so two tabs (or two quick clicks) cannot both take the last place. The
 * state lives on the learner's ResProgress row for that product: no new table.
 * The trial's usage (trial-gate.ts) and the "try first, then see" reveal state
 * (reveal-gate.ts) both keep theirs this way, on different products' rows.
 */

const key = (userId: string, productId: string) => ({ userId_productId: { userId, productId } });

export async function withProgressState<S, T>(
  userId: string,
  productId: string,
  read: (raw: unknown) => S,
  empty: () => S,
  decide: (state: S) => { next: S | null; result: T },
): Promise<T> {
  // Two first-ever calls at once can both try to create the row; the loser finds it made and goes on.
  await prisma.resProgress
    .upsert({ where: key(userId, productId), create: { userId, productId, state: empty() as unknown as Prisma.InputJsonValue }, update: {} })
    .catch((error: unknown) => {
      if ((error as { code?: string } | null)?.code !== "P2002") throw error;
    });
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ state: unknown }[]>`SELECT "state" FROM "ResProgress" WHERE "userId" = ${userId} AND "productId" = ${productId} FOR UPDATE`;
    const { next, result } = decide(read(rows[0]?.state));
    if (next) await tx.resProgress.update({ where: key(userId, productId), data: { state: next as unknown as Prisma.InputJsonValue } });
    return result;
  });
}

/** The state without a lock, for reads that decide nothing. */
export async function progressState<S>(userId: string, productId: string, read: (raw: unknown) => S): Promise<S> {
  const row = await prisma.resProgress.findUnique({ where: key(userId, productId), select: { state: true } });
  return read(row?.state);
}
