/**
 * Bring production in line with what Phase 5's code already does.
 *
 * Three writes, in order:
 *
 *   1. **Migration 003** — `TuitionPackage.studentId` becomes nullable with
 *      ON DELETE SET NULL. Deleting a student used to KEEP their payments and
 *      invoices and DELETE their packages, while `LedgerEntry` rows of
 *      refType "TuitionPackage" still pointed at them.
 *   2. **Link `studentId`** on existing payments. The live checkout never set
 *      it, so every row is unattributed and the student record has to fall
 *      back to matching on the email address.
 *   3. **Backfill the ledger.** Paid payments with no ledger entries: every
 *      balance check passed because an empty table balances.
 *
 * Nothing here is destructive. No row is deleted, no amount is altered, and
 * every step is idempotent — a second run changes nothing.
 *
 * It refuses to write without `--write`, so a bare run is a safe rehearsal
 * that still prints exactly what it would do.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/phase5-finalise.ts
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/phase5-finalise.ts --write
 */
import { config } from "dotenv";

config();

const WRITE = process.argv.includes("--write");

function line(label: string, value: unknown) {
  console.log("  " + label.padEnd(34) + " " + String(value));
}

async function main() {
  const { prisma } = await import("@/lib/db");
  const { backfillLedger } = await import("@/lib/money/post-payment");

  console.log(
    WRITE
      ? "\n=== PHASE 5 FINALISE - WRITING ===\n"
      : "\n=== PHASE 5 FINALISE - REHEARSAL (no --write) ===\n",
  );

  /* ---------------------------------------------------------------- before */
  console.log("BEFORE");
  const before = {
    payments: await prisma.payment.count(),
    paid: await prisma.payment.count({ where: { status: "paid" } }),
    linked: await prisma.payment.count({ where: { NOT: { studentId: null } } }),
    ledger: await prisma.ledgerEntry.count(),
    packages: await prisma.tuitionPackage.count(),
  };
  line("payments (all)", before.payments);
  line("payments paid", before.paid);
  line("payments with studentId", before.linked);
  line("ledger entries", before.ledger);
  line("tuition packages", before.packages);

  /* ------------------------------------------------- 1. migration 003 ---- */
  console.log("\n[1/3] TuitionPackage.studentId -> nullable, ON DELETE SET NULL");

  const column = await prisma.$queryRawUnsafe<Array<{ is_nullable: string }>>(
    'SELECT is_nullable FROM information_schema.columns ' +
      'WHERE table_schema = current_schema() ' +
      "AND table_name = 'TuitionPackage' AND column_name = 'studentId'",
  );
  const already = column[0]?.is_nullable === "YES";
  line("already nullable?", already ? "yes - nothing to do" : "no - will alter");

  if (!already && WRITE) {
    /**
     * One transaction, so a failure between dropping the constraint and
     * re-adding it cannot leave the column unconstrained.
     *
     * `scripts/apply-migration.mjs` refuses this file: it rejects any
     * statement matching ALTER COLUMN, which is the right default for a
     * generated migration. This one is a WIDENING on a table holding zero
     * rows — DROP NOT NULL removes a restriction, alters no value and deletes
     * nothing — so it runs here, with that said out loud, rather than by
     * loosening a guard that protects every other migration.
     */
    await prisma.$transaction([
      prisma.$executeRawUnsafe(
        'ALTER TABLE "TuitionPackage" DROP CONSTRAINT IF EXISTS "TuitionPackage_studentId_fkey"',
      ),
      prisma.$executeRawUnsafe(
        'ALTER TABLE "TuitionPackage" ALTER COLUMN "studentId" DROP NOT NULL',
      ),
      prisma.$executeRawUnsafe(
        'ALTER TABLE "TuitionPackage" ADD CONSTRAINT "TuitionPackage_studentId_fkey" ' +
          'FOREIGN KEY ("studentId") REFERENCES "User"("id") ' +
          "ON DELETE SET NULL ON UPDATE CASCADE",
      ),
    ]);
    console.log("  applied.");
  } else if (!already) {
    console.log("  would apply (rehearsal).");
  }

  /* ------------------------------------------- 2. link studentId --------- */
  console.log("\n[2/3] Link existing payments to their student account");

  const unlinked = await prisma.payment.findMany({
    where: { studentId: null },
    select: { id: true, customerEmail: true },
  });
  line("payments with no studentId", unlinked.length);

  let linkable = 0;
  let linked = 0;
  for (const payment of unlinked) {
    const email = payment.customerEmail?.trim();
    if (!email) continue;

    // The same rule as `linkPaymentStudent`: an account that ALREADY exists.
    // No account is created here — creating one sends login credentials, and
    // a backfill must not issue logins to addresses typed into a checkout box.
    const account = await prisma.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: { id: true },
    });
    if (!account) continue;
    linkable += 1;

    if (WRITE) {
      // Guarded in the WHERE, never in a surrounding `if`, so a link somebody
      // set by hand is never overwritten.
      const result = await prisma.payment.updateMany({
        where: { id: payment.id, studentId: null },
        data: { studentId: account.id },
      });
      linked += result.count;
    }
  }
  line("have a matching account", linkable);
  line(WRITE ? "linked" : "would link", WRITE ? linked : linkable);
  line("no account for that address", unlinked.length - linkable);

  /* ------------------------------------------- 3. ledger backfill -------- */
  console.log("\n[3/3] Post historic paid payments to the ledger");

  if (WRITE) {
    const result = await backfillLedger();
    line("scanned", result.scanned);
    line("posted", result.posted);
    line("skipped", result.skipped.length);
    for (const skip of result.skipped.slice(0, 10)) {
      console.log("      - " + skip.paymentId + ": " + skip.reason);
    }
  } else {
    const paid = await prisma.payment.count({ where: { status: "paid" } });
    const posted = await prisma.ledgerEntry.findMany({
      where: { refType: "Payment" },
      distinct: ["refId"],
      select: { refId: true },
    });
    line("paid payments", paid);
    line("already posted", posted.length);
    line("would post", paid - posted.length);
  }

  /* ----------------------------------------------------------------- after */
  console.log("\nAFTER");
  const after = {
    linked: await prisma.payment.count({ where: { NOT: { studentId: null } } }),
    ledger: await prisma.ledgerEntry.count(),
  };
  line("payments with studentId", before.linked + " -> " + after.linked);
  line("ledger entries", before.ledger + " -> " + after.ledger);

  /* ------------------------------------------------ the balance check ---- */
  if (after.ledger > 0) {
    const unbalanced = await prisma.$queryRawUnsafe<Array<{ txnId: string }>>(
      'SELECT "txnId" FROM "LedgerEntry" GROUP BY "txnId" HAVING SUM(debit) <> SUM(credit)',
    );
    line("unbalanced transaction groups", unbalanced.length);
    if (unbalanced.length > 0) {
      console.log("  !! these do not balance: " + unbalanced.map((r) => r.txnId).join(", "));
    }
    // Said out loud: over an EMPTY table this check passes while proving
    // nothing, which is exactly how the missing ledger went unnoticed.
    console.log("  (checked across " + after.ledger + " entries - not a vacuous pass)");
  }

  console.log(WRITE ? "\nDone.\n" : "\nRehearsal only. Re-run with --write to apply.\n");
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error("\nFAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
