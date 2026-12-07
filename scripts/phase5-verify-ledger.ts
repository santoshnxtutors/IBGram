/**
 * Does the ledger say the right thing, not merely a self-consistent thing?
 *
 * Read-only. `phase5-finalise.ts` already proved every transaction group
 * BALANCES, which is necessary and nowhere near sufficient: a group that
 * debits cash 500 and credits commission 500 for a 12,000 payment balances
 * perfectly and is completely wrong. Balance is an internal check; this one
 * compares the ledger against the thing it is supposed to describe.
 *
 * For each paid payment it asserts, per group:
 *
 *   1. cash debit                      == the payment's own amount
 *   2. commission + tutor_payable      == the cash debit
 *   3. commission                      == what `commissionFor` resolves today
 *
 * (3) matters most. The ledger CREDITS tutor_payable here and the payout run
 * DEBITS it later; if the two resolve commission differently the liability
 * never nets to zero and the gap grows with every payment.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/phase5-verify-ledger.ts
 */
import { config } from "dotenv";

config();

async function main() {
  const { prisma } = await import("@/lib/db");
  const { commissionFor } = await import("@/lib/money/commission");
  const { toMoney } = await import("@/lib/money/decimal");

  const payments = await prisma.payment.findMany({
    where: { status: "paid" },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      orderId: true,
      amount: true,
      currency: true,
      tutorId: true,
      paidAt: true,
      createdAt: true,
    },
  });

  const rules = await prisma.commissionRule.findMany({ where: { enabled: true } });

  console.log("\n=== LEDGER vs PAYMENTS ===\n");
  console.log(
    "  " +
      "order".padEnd(22) +
      "amount".padStart(12) +
      "cash".padStart(12) +
      "commission".padStart(12) +
      "tutor".padStart(12) +
      "  verdict",
  );

  const problems: string[] = [];
  let checked = 0;

  for (const payment of payments) {
    const entries = await prisma.ledgerEntry.findMany({
      where: { refType: "Payment", refId: payment.id },
      select: { account: true, debit: true, credit: true },
    });

    if (entries.length === 0) {
      problems.push(payment.orderId + ": no ledger entries at all");
      continue;
    }
    checked += 1;

    // Numbers are fine HERE: this is a test comparing what the Decimal code
    // produced. It is not doing the business arithmetic.
    const net = (account: string) =>
      entries
        .filter((e) => e.account === account)
        .reduce((sum, e) => sum + Number(e.debit) - Number(e.credit), 0);

    const amount = Number(payment.amount);
    const cash = net("cash");
    const commission = -net("commission");
    const tutor = -net("tutor_payable");

    const expected = commissionFor(toMoney(payment.amount), rules as never, {
      tutorId: payment.tutorId,
      citySlug: null,
      subject: null,
      appliesTo: "tuition",
      on: payment.paidAt ?? payment.createdAt,
    } as never);
    const expectedCommission = Number(expected.commission.toFixed(2));

    const faults: string[] = [];
    if (Math.abs(cash - amount) > 0.005) faults.push("cash != amount");
    if (Math.abs(commission + tutor - cash) > 0.005) faults.push("split != cash");
    if (Math.abs(commission - expectedCommission) > 0.005) {
      faults.push("commission != rule (" + expectedCommission.toFixed(2) + ")");
    }

    console.log(
      "  " +
        payment.orderId.slice(0, 20).padEnd(22) +
        amount.toFixed(2).padStart(12) +
        cash.toFixed(2).padStart(12) +
        commission.toFixed(2).padStart(12) +
        tutor.toFixed(2).padStart(12) +
        "  " +
        (faults.length === 0 ? "ok" : "FAIL: " + faults.join(", ")),
    );
    if (faults.length > 0) problems.push(payment.orderId + ": " + faults.join(", "));
  }

  /* ---- totals, as a second opinion on the whole set ---------------------- */
  const totals = await prisma.ledgerEntry.groupBy({
    by: ["account"],
    _sum: { debit: true, credit: true },
  });

  console.log("\n=== ACCOUNT TOTALS ===\n");
  for (const row of totals) {
    const debit = Number(row._sum.debit ?? 0);
    const credit = Number(row._sum.credit ?? 0);
    console.log(
      "  " +
        row.account.padEnd(20) +
        ("debit " + debit.toFixed(2)).padStart(20) +
        ("credit " + credit.toFixed(2)).padStart(22),
    );
  }

  const paidSum = payments.reduce((sum, p) => sum + Number(p.amount), 0);
  const cashTotal = Number(totals.find((t) => t.account === "cash")?._sum.debit ?? 0);
  console.log("\n  paid payments total  " + paidSum.toFixed(2));
  console.log("  ledger cash debits   " + cashTotal.toFixed(2));
  if (Math.abs(paidSum - cashTotal) > 0.005) {
    problems.push("cash debits (" + cashTotal.toFixed(2) + ") != paid total (" + paidSum.toFixed(2) + ")");
  }

  console.log("\n=== VERDICT ===\n");
  console.log("  payments checked     " + checked + " of " + payments.length);
  if (problems.length === 0) {
    console.log("  problems             none\n");
  } else {
    console.log("  problems             " + problems.length);
    for (const problem of problems) console.log("    - " + problem);
    console.log("");
    process.exitCode = 1;
  }

  await prisma.$disconnect();
}

main().catch((error) => {
  console.error("\nFAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
