import "server-only";

import { prisma } from "@/lib/db";
import { toMoney } from "@/lib/money/decimal";
import { ACCOUNTS, buildTransaction, toStoredEntries } from "@/lib/money/ledger";
import { invoiceNumberPrefix, invoiceYear, withNumber } from "@/lib/packages/numbering";

import { accessLine } from "./offer";
import type { ProductDetails } from "./types";

/**
 * The books for one paid Resources order: an invoice in the same numbered
 * run as every other IBGram invoice (INV-2026-000123), so it lists on the
 * student's Payments page and in /admin/invoices like a tuition one, and a
 * ledger entry, so the sale is revenue in the money ledger (cash in, all of it
 * IBGram's: no tutor share on a resource).
 *
 * Idempotent. The confirm action, the webhook and any retry may all call it;
 * an advisory lock on the order lets one of them write and the others find
 * the invoice already there. `withNumber` wraps the transaction, not the
 * other way round, because a taken number aborts the whole transaction.
 */

export type Sale = { invoiceId: string; number: string; created: boolean };

export const saleTxnId = (orderId: string) => `ressale_${orderId}`;

export async function recordSale(orderId: string): Promise<Sale | null> {
  const order = await prisma.resOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      userId: true,
      status: true,
      amount: true,
      currency: true,
      paidAt: true,
      createdAt: true,
      upgradeFrom: true,
      plan: true,
      product: { select: { title: true, accessDays: true, details: true } },
    },
  });
  if (!order || order.status !== "paid") return null;

  const at = order.paidAt ?? order.createdAt;
  const year = invoiceYear(at);
  const issued = await prisma.invoice.count({ where: { number: { startsWith: invoiceNumberPrefix(year) } } }).catch(() => 0);
  const title = order.product.title.split(":")[0];
  const details = (order.product.details ?? {}) as ProductDetails;
  // "2 years access", or "Access until 31 May 2027" for an exam pass; a Family Pass says it is for two children.
  const span = accessLine({ accessDays: order.product.accessDays, details });
  const from = order.upgradeFrom ? order.upgradeFrom.split(",").filter(Boolean) : [];
  const named = from.length ? await prisma.resProduct.findMany({ where: { slug: { in: from } }, select: { title: true } }).catch(() => []) : [];
  const credited = named.length ? ` · less credit for ${named.map((p) => p.title.split(":")[0]).join(" and ")}` : "";
  const what = `IBGram Resources: ${title}${order.plan === "family" ? " · Family, 2 children" : ""} · ${span}${credited}`;

  return withNumber({ year, startSequence: issued + 1 }, (number) =>
    prisma.$transaction(async (tx): Promise<Sale> => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`res:${order.id}`}))`;

      const existing = await tx.invoice.findFirst({ where: { resOrderId: order.id }, select: { id: true, number: true } });
      const invoice =
        existing ??
        (await tx.invoice.create({
          data: {
            number,
            kind: "resource",
            studentId: order.userId,
            resOrderId: order.id,
            amount: order.amount.toFixed(2),
            tax: "0",
            currency: order.currency,
            status: "paid",
            issuedAt: at,
            paidAt: at,
            notes: what,
          },
          select: { id: true, number: true },
        }));

      const txnId = saleTxnId(order.id);
      const posted = await tx.ledgerEntry.count({ where: { txnId } });
      if (posted === 0) {
        const amount = toMoney(order.amount.toFixed(2));
        await tx.ledgerEntry.createMany({
          data: toStoredEntries(
            buildTransaction({
              txnId,
              refType: "ResOrder",
              refId: order.id,
              currency: order.currency,
              entryDate: at,
              note: what,
              lines: [
                { account: ACCOUNTS.cash, debit: amount },
                { account: ACCOUNTS.commission, credit: amount },
              ],
            }),
          ),
        });
      }

      return { invoiceId: invoice.id, number: invoice.number, created: !existing };
    }),
  );
}
