import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Receipt } from "lucide-react";

import { GroupNav, NotMigrated, PageTitle, tutorButton } from "@/components/tutor";

import { isProblem, loadStatement, selfBillNumber } from "../../_lib/t4-data";
import { PrintButton } from "../../_lib/t4-islands";
import { PrintRules, StatementDocument, longDate, periodLabel } from "../../_lib/t4-view";

export const metadata: Metadata = { title: "Self-billing invoice" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

const METHODS: Record<string, string> = { bank: "Bank transfer", upi: "UPI", manual: "By hand" };

/**
 * The self-billing invoice for one payout.
 *
 * Same loader and the same figures as the statement, in the form a tax return
 * wants — because they are the same money. The `[id]` is the payout id, which
 * is what makes "one invoice per payout" true by construction rather than by a
 * uniqueness check somebody has to maintain.
 */
export default async function TutorInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await loadStatement(id);

  if (isProblem(result)) {
    if (result.problem === "not-migrated") {
      return (
        <div className="flex flex-col gap-6 md:gap-8">
          <PageTitle title="Self-billing invoice">
            <GroupNav group="earnings" label="Earnings sections" />
          </PageTitle>
          <NotMigrated what={result.what} />
        </div>
      );
    }
    notFound();
  }

  const { payout, ledger, identity, problems } = result;

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PrintRules />

      <div className="t4-print-hide">
        <PageTitle
          title="Self-billing invoice"
          lede={`${selfBillNumber(payout)} · ${periodLabel(payout.periodStart, payout.periodEnd)}`}
          actions={
            <>
              <PrintButton label="Save as PDF" />
              <Link href={`/tutor/payouts/${payout.id}`} {...tutorButton("ghost")}>
                <Receipt className="size-4" aria-hidden /> Statement
              </Link>
              <Link href="/tutor/invoices" {...tutorButton("ghost")}>
                <ArrowLeft className="size-4" aria-hidden /> All invoices
              </Link>
            </>
          }
        >
          <GroupNav group="earnings" label="Earnings sections" />
        </PageTitle>
      </div>

      <StatementDocument
        variant="invoice"
        number={selfBillNumber(payout)}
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
        currency={payout.currency || ledger.currency}
        problems={problems}
      />
    </div>
  );
}
