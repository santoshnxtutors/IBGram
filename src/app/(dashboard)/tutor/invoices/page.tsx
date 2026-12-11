import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight } from "lucide-react";

import { EmptyInvite, GroupNav, NotMigrated, PageTitle, Panel, Section, tutorButton } from "@/components/tutor";
import { formatMoney } from "@/lib/money/decimal";

import { isProblem, loadPayoutList, selfBillNumber } from "../_lib/t4-data";
import { longDate, periodLabel } from "../_lib/t4-view";

export const metadata: Metadata = { title: "Invoices" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

/** Head and rows share it; the head appears at `sm`, where the rows stop stacking. */
const COLS = "sm:grid-cols-[minmax(140px,auto)_minmax(0,1fr)_minmax(112px,auto)_20px]";

const earningsNav = <GroupNav group="earnings" label="Earnings sections" />;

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
      <div className="flex flex-col gap-6 md:gap-8">
        <PageTitle title="Invoices" lede="A self-billing invoice for each payout, for your own tax records.">
          {earningsNav}
        </PageTitle>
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
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title="Invoices"
        lede="IB Gram raises one self-billing invoice per payout, so you have a document for your own tax records without having to write one."
      >
        {earningsNav}
      </PageTitle>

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
              aria-hidden
              className={`hidden border-b px-4 py-2.5 text-[13px] font-semibold sm:grid sm:items-center sm:gap-x-4 ${COLS}`}
              style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)", color: "var(--ac-ink-3)" }}
            >
              <span>Invoice</span>
              <span>Period</span>
              <span className="text-right">Total</span>
              <span />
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
                    className={`tu-row-link grid min-h-11 grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 px-4 py-3.5 sm:items-center ${COLS}`}
                  >
                    <span className="tu-fig min-w-0 break-all text-[14px] font-semibold" style={{ color: "var(--ac-ink)" }}>
                      {selfBillNumber(payout)}
                    </span>
                    {/* Under the number on a phone, its own column from `sm`. */}
                    <span className="col-span-2 min-w-0 text-[14px] sm:col-span-1" style={{ color: "var(--ac-ink-2)" }}>
                      {periodLabel(payout.periodStart, payout.periodEnd)}
                      <span className="sm:hidden"> · issued {longDate(payout.paidAt ?? payout.periodEnd)}</span>
                    </span>
                    {/* Beside the number on a phone, so the total is never pushed off the row. */}
                    <span
                      className="tu-fig col-start-2 row-start-1 whitespace-nowrap text-right font-semibold sm:col-start-3"
                      style={{ color: "var(--ac-navy-900)" }}
                      data-money=""
                    >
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
