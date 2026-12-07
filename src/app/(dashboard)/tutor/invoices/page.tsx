import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight, Receipt } from "lucide-react";

import { EmptyInvite, NotMigrated, PageTitle, Panel, Section, tutorButton } from "@/components/tutor";
import { formatMoney } from "@/lib/money/decimal";

import { isProblem, loadPayoutList, selfBillNumber } from "../_lib/t4-data";
import { longDate, periodLabel } from "../_lib/t4-view";

export const metadata: Metadata = { title: "Invoices" };
export const dynamic = "force-dynamic";

const COLS = "sm:grid-cols-[150px_minmax(0,1fr)_120px_28px]";

/**
 * Self-billing invoices, one per payout.
 *
 * The numbers are DERIVED from the payout, not stored. `Invoice` rows of
 * `kind: "payout"` exist in the schema and nothing writes one, and creating a
 * row the first time a tutor opens this page would mean the invoice number
 * depended on who looked first. `Payout.id` is unique and immutable, and a
 * period can only produce one payout, so the derived number is stable and
 * unique without a write to the books.
 */
export default async function TutorInvoicesPage() {
  const result = await loadPayoutList();

  if (isProblem(result)) {
    return (
      <div className="flex flex-col gap-7">
        <PageTitle title="Invoices" lede="A self-billing invoice for each payout, for your own tax records." />
        {result.problem === "not-migrated" ? (
          <NotMigrated what={result.what} />
        ) : (
          <EmptyInvite title="We cannot find your tutor profile">
            Invoices are raised against a tutor profile, and your login is not linked to one yet.
          </EmptyInvite>
        )}
      </div>
    );
  }

  const { payouts } = result;

  return (
    <div className="flex flex-col gap-7">
      <PageTitle
        title="Invoices"
        lede="IB Gram raises one self-billing invoice per payout, so you have a document for your own tax records without having to write one."
        actions={
          <Link href="/tutor/payouts" {...tutorButton("ghost")}>
            <Receipt className="size-4" aria-hidden /> Statements
          </Link>
        }
      />

      <Section label="Your invoices">
        {payouts.length === 0 ? (
          <EmptyInvite
            title="No invoices yet"
            action={
              <Link href="/tutor/earnings" {...tutorButton("primary")}>
                See what you have earned
              </Link>
            }
          >
            An invoice is raised the moment a payout period is approved, for the same amount as the statement.
            Nothing has been approved for you yet.
          </EmptyInvite>
        ) : (
          <Panel>
            <div
              className={`hidden border-b px-4 py-2 sm:grid sm:items-center sm:gap-x-4 ${COLS}`}
              style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
            >
              <span className="ac-section">Invoice</span>
              <span className="ac-section">Period</span>
              <span className="ac-section text-right">Total</span>
              <span className="sr-only">Open</span>
            </div>
            <ul>
              {payouts.map((payout, index) => (
                <li
                  key={payout.id}
                  className={index > 0 ? "border-t" : undefined}
                  style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                >
                  <Link
                    href={`/tutor/invoices/${payout.id}`}
                    className={`grid grid-cols-1 gap-x-4 gap-y-1 px-4 py-3 sm:items-center ${COLS}`}
                  >
                    <span className="ac-data min-w-0 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                      {selfBillNumber(payout)}
                    </span>
                    <span className="min-w-0 truncate" style={{ color: "var(--ac-ink-2)" }}>
                      {periodLabel(payout.periodStart, payout.periodEnd)}
                      <span className="sm:hidden"> · issued {longDate(payout.paidAt ?? payout.periodEnd)}</span>
                    </span>
                    <span className="ac-num font-semibold tabular-nums sm:text-right">
                      {formatMoney(payout.netAmount, payout.currency)}
                    </span>
                    <ChevronRight
                      className="hidden size-4 shrink-0 sm:block"
                      style={{ color: "var(--ac-ink-3)" }}
                      aria-hidden
                    />
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>
    </div>
  );
}
