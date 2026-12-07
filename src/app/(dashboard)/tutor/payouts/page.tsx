import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight, FileText } from "lucide-react";

import {
  EmptyInvite,
  NotMigrated,
  PageTitle,
  Panel,
  Section,
  Spine,
  StatusDot,
  tutorButton,
} from "@/components/tutor";
import { formatMoney } from "@/lib/money/decimal";

import { loadBankDetails } from "../_lib/t1-actions";
import { PAYOUT_DAY_OF_MONTH } from "../_lib/pay-strip";
import { isProblem, loadPayoutList, loadPreferences, selfBillNumber } from "../_lib/t4-data";
import { PreferencesForm } from "../_lib/t4-islands";
import { longDate, periodLabel } from "../_lib/t4-view";

export const metadata: Metadata = { title: "Statements & payouts" };
export const dynamic = "force-dynamic";

/** Shared by the header strip and every row, so the columns line up. */
const COLS = "lg:grid-cols-[minmax(0,1fr)_72px_112px_116px_minmax(140px,1fr)_28px]";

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
      <div className="flex flex-col gap-7">
        <PageTitle title="Statements & payouts" lede="What IB Gram has paid you, and how you want to be paid." />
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
    <div className="flex flex-col gap-7">
      <PageTitle
        title="Statements & payouts"
        lede="One statement per payout period, with the sessions behind it. Open any of them to check the working or save it for your records."
        actions={
          <Link href="/tutor/invoices" {...tutorButton("ghost")}>
            <FileText className="size-4" aria-hidden /> Self-billing invoices
          </Link>
        }
      />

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
              className={`hidden border-b px-3 py-2 lg:grid lg:items-center lg:gap-x-4 ${COLS}`}
              style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
            >
              <span className="ac-section">Period</span>
              <span className="ac-section text-right">Lines</span>
              <span className="ac-section text-right">IB Gram fee</span>
              <span className="ac-section text-right">Paid to you</span>
              <span className="ac-section">How &amp; when</span>
              <span className="sr-only">Open</span>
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
                    <Spine state={paid ? "done" : "active"}>
                      <Link
                        href={`/tutor/payouts/${payout.id}`}
                        className={`grid grid-cols-1 gap-x-4 gap-y-1.5 py-3 pr-3 lg:items-center ${COLS}`}
                      >
                        <span className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
                          {periodLabel(payout.periodStart, payout.periodEnd)}
                        </span>

                        <span className="flex items-baseline justify-between gap-3 lg:hidden">
                          <span className="ac-section">Lines</span>
                          <span className="ac-num tabular-nums">{payout.sessionCount}</span>
                        </span>
                        <span className="ac-num hidden tabular-nums lg:block lg:text-right">{payout.sessionCount}</span>

                        <span className="flex items-baseline justify-between gap-3 lg:hidden">
                          <span className="ac-section">IB Gram fee</span>
                          <span className="ac-num tabular-nums">−{formatMoney(payout.commission, payout.currency)}</span>
                        </span>
                        <span
                          className="ac-num hidden tabular-nums lg:block lg:text-right"
                          style={{ color: "var(--ac-ink-2)" }}
                        >
                          −{formatMoney(payout.commission, payout.currency)}
                        </span>

                        <span className="flex items-baseline justify-between gap-3 lg:hidden">
                          <span className="ac-section">Paid to you</span>
                          <span className="ac-num font-semibold tabular-nums">
                            {formatMoney(payout.netAmount, payout.currency)}
                          </span>
                        </span>
                        <span className="ac-num hidden font-semibold tabular-nums lg:block lg:text-right">
                          {formatMoney(payout.netAmount, payout.currency)}
                        </span>

                        <span className="min-w-0">
                          <StatusDot
                            tone={paid ? "ok" : "info"}
                            label={paid ? `Paid ${longDate(payout.paidAt)}` : "Approved, awaiting transfer"}
                          />
                          <span className="mt-0.5 block truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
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
                    </Spine>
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
          <Panel className="px-4 py-4">
            <p className="mb-1 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
              Payouts run monthly, on the {PAYOUT_DAY_OF_MONTH}
              <Ordinal day={PAYOUT_DAY_OF_MONTH} />, for everything approved by then. Finance holds a payout until it
              clears the minimum you set here.
            </p>
            <p className="mb-4 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
              {!bank.migrated ? (
                // The P2021 case, said plainly rather than as "no account on
                // file" — which would be a different and wrong statement.
                <>Bank details are not switched on in this environment yet, so there is nothing to show here.</>
              ) : bank.account ? (
                <>
                  Bank transfers go to <strong>{bank.account.accountName}</strong>,{" "}
                  <span className="ac-data">{bank.account.accountMask}</span> at{" "}
                  <span className="ac-data">{bank.account.ifsc}</span>.{" "}
                  <Link href="/tutor/settings" className="font-semibold underline underline-offset-2">
                    Change it in settings
                  </Link>
                  . Your account number is stored encrypted and is never shown again, here or anywhere.
                </>
              ) : (
                <>
                  We do not have a bank account on file for you yet.{" "}
                  <Link href="/tutor/settings" className="font-semibold underline underline-offset-2">
                    Add it in settings
                  </Link>
                  . Your account number is stored encrypted and is never shown again, here or anywhere.
                </>
              )}
            </p>
            <PreferencesForm
              values={{
                method: prefs.preferences.method,
                // Fixed-scale text, straight off the Decimal. Never a number:
                // this string goes back into a form and then into `toMoney`.
                minimum: prefs.preferences.minimum ? prefs.preferences.minimum.toFixed(2) : "",
                upiId: prefs.preferences.upiId ?? "",
              }}
            />
          </Panel>
        )}
      </Section>
    </div>
  );
}
