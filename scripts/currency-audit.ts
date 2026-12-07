/**
 * What currencies are actually in the money tables?
 *
 * Read-only. Before deciding how to convert, establish whether there is
 * anything to convert and how much money is on the wrong side of the line.
 * A reporting bug that affects one ₹1 test row and one that mis-states a
 * quarter of revenue need very different responses, and only the data says
 * which this is.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/currency-audit.ts
 */
import { config } from "dotenv";

config();

async function main() {
  const { prisma } = await import("@/lib/db");

  const show = async (
    label: string,
    rows: Array<{ currency: string | null; _count: { _all: number }; _sum: { amount: unknown } }>,
  ) => {
    console.log("\n" + label);
    if (rows.length === 0) {
      console.log("  (no rows)");
      return;
    }
    for (const row of rows) {
      const code = row.currency ?? "(null)";
      // Printed as a string, never summed across codes — that is the bug.
      console.log(
        "  " + code.padEnd(10) + String(row._count._all).padStart(6) + " rows   " +
          String(row._sum.amount ?? 0).padStart(14),
      );
    }
    console.log("  distinct currencies: " + rows.length + (rows.length > 1 ? "   <-- MIXED" : ""));
  };

  console.log("\n=== CURRENCY AUDIT ===");

  await show(
    "Payment (all)",
    await prisma.payment.groupBy({
      by: ["currency"],
      _count: { _all: true },
      _sum: { amount: true },
      orderBy: { _count: { currency: "desc" } },
    }),
  );

  await show(
    "Payment (paid only - what revenue reports use)",
    await prisma.payment.groupBy({
      by: ["currency"],
      where: { status: "paid" },
      _count: { _all: true },
      _sum: { amount: true },
      orderBy: { _count: { currency: "desc" } },
    }),
  );

  for (const [label, model] of [
    ["Refund", prisma.refund],
    ["Invoice", prisma.invoice],
    ["TuitionPackage", prisma.tuitionPackage],
    ["LedgerEntry", prisma.ledgerEntry],
  ] as const) {
    try {
      const rows = await (model as { groupBy: (args: unknown) => Promise<unknown> }).groupBy({
        by: ["currency"],
        _count: { _all: true },
        orderBy: { _count: { currency: "desc" } },
      });
      const list = rows as Array<{ currency: string | null; _count: { _all: number } }>;
      console.log("\n" + label);
      if (list.length === 0) console.log("  (no rows)");
      for (const row of list) {
        console.log("  " + (row.currency ?? "(null)").padEnd(10) + String(row._count._all).padStart(6) + " rows");
      }
      if (list.length > 1) console.log("  <-- MIXED");
    } catch (error) {
      console.log("\n" + label + "\n  (no currency column or not queryable)");
      void error;
    }
  }

  /* ---- the specific rows the screenshot is about ----------------------- */
  console.log("\n=== PAID PAYMENTS, ONE BY ONE ===\n");
  const paid = await prisma.payment.findMany({
    where: { status: "paid" },
    orderBy: { createdAt: "asc" },
    select: { orderId: true, amount: true, currency: true, tutorName: true },
  });
  for (const row of paid) {
    console.log(
      "  " + row.orderId.slice(0, 22).padEnd(24) +
        String(row.amount).padStart(12) + "  " + (row.currency || "(blank)"),
    );
  }

  const codes = new Set(paid.map((p) => p.currency || "(blank)"));
  console.log("\n=== VERDICT ===\n");
  console.log("  paid payments      " + paid.length);
  console.log("  distinct currencies " + [...codes].join(", "));
  console.log(
    codes.size > 1
      ? "\n  MIXED: summing these into one figure is wrong and needs conversion.\n"
      : "\n  Single currency: today's totals are arithmetically correct, but the\n" +
        "  code still has no conversion, so the first non-INR payment breaks them.\n",
  );

  await prisma.$disconnect();
}

main().catch((error) => {
  console.error("\nFAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
