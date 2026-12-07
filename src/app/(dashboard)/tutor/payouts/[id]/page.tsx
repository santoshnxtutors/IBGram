import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, FileText } from "lucide-react";

import { NotMigrated, PageTitle, tutorButton } from "@/components/tutor";

import { isProblem, loadStatement, selfBillNumber } from "../../_lib/t4-data";
import { PrintButton } from "../../_lib/t4-islands";
import { PrintRules, StatementDocument, longDate, periodLabel } from "../../_lib/t4-view";

export const metadata: Metadata = { title: "Payout statement" };
export const dynamic = "force-dynamic";

const METHODS: Record<string, string> = { bank: "Bank transfer", upi: "UPI", manual: "By hand" };

/**
 * One statement, with the sessions behind it and the working shown.
 *
 * The lines are re-priced from this tutor's own rows by the same rules the
 * payout run used, and `statementProblems` compares the result to the figures
 * actually stored on the statement. They agree in every normal case; when they
 * do not, the page says so at the top rather than showing a number it cannot
 * stand behind.
 *
 * The id comes from the URL and is never trusted on its own: `loadStatement`
 * queries with the signed-in tutor's id alongside it, so another tutor's
 * statement is simply not found.
 */
export default async function TutorStatementPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await loadStatement(id);

  if (isProblem(result)) {
    if (result.problem === "not-migrated") {
      return (
        <div className="flex flex-col gap-7">
          <PageTitle title="Payout statement" />
          <NotMigrated what={result.what} />
        </div>
      );
    }
    // A statement that is not yours and a statement that does not exist give
    // the same answer. Anything else leaks which ids are real.
    notFound();
  }

  const { payout, ledger, identity, problems } = result;
  const currency = payout.currency || ledger.currency;

  return (
    <div className="flex flex-col gap-6">
      <PrintRules />

      <div className="t4-print-hide">
        <PageTitle
          title="Payout statement"
          lede={periodLabel(payout.periodStart, payout.periodEnd)}
          actions={
            <>
              <PrintButton label="Save as PDF" />
              <Link href={`/tutor/invoices/${payout.id}`} {...tutorButton("ghost")}>
                <FileText className="size-4" aria-hidden /> Invoice
              </Link>
              <Link href="/tutor/payouts" {...tutorButton("ghost")}>
                <ArrowLeft className="size-4" aria-hidden /> All statements
              </Link>
            </>
          }
        />
      </div>

      <StatementDocument
        variant="statement"
        number={payout.id}
        tutorName={identity.displayName}
        period={periodLabel(payout.periodStart, payout.periodEnd)}
        issuedOn={longDate(payout.paidAt ?? payout.periodEnd)}
        method={METHODS[payout.method] ?? payout.method}
        reference={payout.reference}
        paidOn={longDate(payout.paidAt)}
        rows={ledger.rows}
        gross={payout.grossAmount}
        commission={payout.commission}
        net={payout.netAmount}
        currency={currency}
        problems={problems}
      >
        <p className="t4-print-hide max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
          Something here not right? Open <strong>Query this line</strong> on the line itself from your{" "}
          <Link href="/tutor/earnings" className="font-semibold underline underline-offset-2">
            earnings page
          </Link>
          . That sends finance the line and its figures as a thread in your messages. The self-billing invoice for
          this period is <span className="ac-data">{selfBillNumber(payout)}</span>.
        </p>
      </StatementDocument>
    </div>
  );
}
