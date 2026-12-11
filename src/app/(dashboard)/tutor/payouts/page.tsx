import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";

import { EmptyInvite, GroupNav, NotMigrated, PageTitle, Panel, Section, tutorButton } from "@/components/tutor";
import { formatMoney } from "@/lib/money/decimal";

import { loadBankDetails } from "../_lib/t1-actions";
import { PAYOUT_DAY_OF_MONTH } from "../_lib/pay-strip";
import { isProblem, loadPayoutList, loadPreferences, selfBillNumber } from "../_lib/t4-data";
import { PreferencesForm } from "../_lib/t4-islands";
import { Chip, longDate, periodLabel } from "../_lib/t4-view";

export const metadata: Metadata = { title: "Statements & payouts" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

/**
 * Shared by the header strip and every row, so the columns line up. The head
 * appears at `lg` and every phone label hides at `lg`: one breakpoint, so the
 * two layouts never both show.
 */
const COLS = "lg:grid-cols-[minmax(0,1fr)_56px_116px_124px_minmax(168px,1fr)_20px]";

/** A figure on a statement row: labelled on a phone, a right-aligned column from `lg`. */
function RowFigure({ label, children, strong }: { label: string; children: ReactNode; strong?: boolean }) {
  return (
    <span className="flex items-baseline justify-between gap-3 lg:block lg:text-right">
      <span className="text-[13px] font-semibold lg:hidden" style={{ color: "var(--ac-ink-3)" }}>
        {label}
      </span>
      <span
        className={`tu-fig whitespace-nowrap ${strong ? "font-semibold" : ""}`}
        style={{ color: strong ? "var(--ac-navy-900)" : "var(--ac-ink-2)" }}
      >
        {children}
      </span>
    </span>
  );
}

const earningsNav = <GroupNav group="earnings" label="Earnings sections" />;

/** "7th". A superscript, not a hard-coded string, so the constant can move. */
function Ordinal({ day }: { day: number }) {
  const suffix = day % 10 === 1 && day !== 11 ? "st" : day % 10 === 2 && day !== 12 ? "nd" : day % 10 === 3 && day !== 13 ? "rd" : "th";
  return <>{suffix}</>;
}

export default async function TutorPayoutsPage() {
  // The bank account is T1's, encrypted in `TutorBankAccount`. Read here only
  // so the tutor can see WHICH account is on file; the number is not in what
  // comes back.
  const [list, prefs, bank] = await Promise.all([loadPayoutList(), loadPreferences(), loadBankDetails()]);

  if (isProblem(list)) {
    return (
      <div className="flex flex-col gap-6 md:gap-8">
        <PageTitle title="Statements & payouts" lede="What IB Gram has paid you, and how you want to be paid.">
          {earningsNav}
        </PageTitle>
        {list.problem === "not-migrated" ? (
          <NotMigrated what={list.what} />
        ) : (
          <EmptyInvite title="We cannot find your tutor profile">
            Statements are attached to a tutor profile, and your login is not linked to one yet. Operations can
            connect them.
          </EmptyInvite>
        )}
      </div>
    );
  }

  const { payouts } = list;

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title="Statements & payouts"
        lede="One statement per payout period, with the sessions behind it. Open any of them to check the working or save it for your records."
      >
        {earningsNav}
      </PageTitle>

      <Section label="Your statements">
        {payouts.length === 0 ? (
          <EmptyInvite
            title="No statements yet"
            action={
              <Link href="/tutor/earnings" {...tutorButton("primary")}>
                See what you have earned
              </Link>
            }
          >
            A statement appears here once finance has approved a payout period. Until then your earnings page is the
            full record of every line you are owed for.
          </EmptyInvite>
        ) : (
          <Panel>
            <div
              aria-hidden
              className={`hidden border-b px-4 py-2.5 text-[13px] font-semibold lg:grid lg:items-center lg:gap-x-4 ${COLS}`}
              style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)", color: "var(--ac-ink-3)" }}
            >
              <span>Period</span>
              <span className="text-right">Lines</span>
              <span className="text-right">IB Gram fee</span>
              <span className="text-right">Paid to you</span>
              <span>How &amp; when</span>
              <span />
            </div>
            <ul>
              {payouts.map((payout, index) => {
                const paid = payout.status === "paid";
                return (
                  <li
                    key={payout.id}
                    className={index > 0 ? "border-t" : undefined}
                    style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                  >
                    <Link
                      href={`/tutor/payouts/${payout.id}`}
                      className={`tu-row-link grid min-h-11 grid-cols-1 gap-x-4 gap-y-2 px-4 py-3.5 lg:items-center ${COLS}`}
                    >
                      <span className="flex min-w-0 items-start justify-between gap-3">
                        <span className="tu-fig min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
                          {periodLabel(payout.periodStart, payout.periodEnd)}
                        </span>
                        <ChevronRight className="mt-0.5 size-4 shrink-0 lg:hidden" style={{ color: "var(--ac-ink-3)" }} aria-hidden />
                      </span>

                      <RowFigure label="Lines">{payout.sessionCount}</RowFigure>
                      <RowFigure label="IB Gram fee">
                        <span data-money="">−{formatMoney(payout.commission, payout.currency)}</span>
                      </RowFigure>
                      <RowFigure label="Paid to you" strong>
                        <span data-money="">{formatMoney(payout.netAmount, payout.currency)}</span>
                      </RowFigure>

                      <span className="flex min-w-0 flex-col items-start gap-1">
                        <Chip
                          style={
                            paid
                              ? { background: "var(--tu-money-soft)", color: "var(--tu-money)" }
                              : { background: "var(--ac-navy-50)", color: "var(--ac-navy-700)" }
                          }
                        >
                          {paid ? `Paid ${longDate(payout.paidAt)}` : "Approved, awaiting transfer"}
                        </Chip>
                        <span className="block max-w-full truncate text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                          {payout.method === "upi" ? "UPI" : payout.method === "manual" ? "By hand" : "Bank transfer"}
                          {payout.reference ? ` · ${payout.reference}` : ""} · {selfBillNumber(payout)}
                        </span>
                      </span>

                      <ChevronRight
                        className="hidden size-4 shrink-0 lg:block"
                        style={{ color: "var(--ac-ink-3)" }}
                        aria-hidden
                      />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </Panel>
        )}
      </Section>

      <Section label="How you want to be paid">
        {isProblem(prefs) ? (
          prefs.problem === "not-migrated" ? (
            <NotMigrated what={prefs.what} />
          ) : null
        ) : (
          <Panel className="flex flex-col gap-5 px-4 py-5 md:px-6">
            <div className="flex flex-col gap-2">
              <p className="max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
                Payouts run monthly, on the {PAYOUT_DAY_OF_MONTH}
                <Ordinal day={PAYOUT_DAY_OF_MONTH} />, for everything approved by then. Finance holds a payout until it
                clears the minimum you set here.
              </p>
              <p className="max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
                {!bank.migrated ? (
                  // The P2021 case, said plainly rather than as "no account on
                  // file" — which would be a different and wrong statement.
                  <>Bank details are not switched on in this environment yet, so there is nothing to show here.</>
                ) : bank.account ? (
                  <>
                    Bank transfers go to <strong style={{ color: "var(--ac-ink)" }}>{bank.account.accountName}</strong>,{" "}
                    <span className="tu-fig text-[14px]">{bank.account.accountMask}</span> at{" "}
                    <span className="tu-fig text-[14px]">{bank.account.ifsc}</span>.{" "}
                    <Link
                      href="/tutor/settings"
                      className="font-semibold underline underline-offset-2"
                      style={{ color: "var(--ac-navy-700)" }}
                    >
                      Change it in settings
                    </Link>
                    . Your account number is stored encrypted and is never shown again, here or anywhere.
                  </>
                ) : (
                  <>
                    We do not have a bank account on file for you yet.{" "}
                    <Link
                      href="/tutor/settings"
                      className="font-semibold underline underline-offset-2"
                      style={{ color: "var(--ac-navy-700)" }}
                    >
                      Add it in settings
                    </Link>
                    . Your account number is stored encrypted and is never shown again, here or anywhere.
                  </>
                )}
              </p>
            </div>
            <PreferencesForm
              values={{
                method: prefs.preferences.method,
                // Fixed-scale text, straight off the Decimal. Never a number:
                // this string goes back into a form and then into `toMoney`.
                minimum: prefs.preferences.minimum ? prefs.preferences.minimum.toFixed(2) : "",
                upiMask: prefs.preferences.upiMask,
              }}
            />
          </Panel>
        )}
      </Section>
    </div>
  );
}
