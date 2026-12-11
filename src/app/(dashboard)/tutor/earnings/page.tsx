import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ScrollText } from "lucide-react";

import {
  EmptyInvite,
  GroupNav,
  NotMigrated,
  PageTitle,
  Panel,
  Section,
  StandingPanel,
  tutorButton,
} from "@/components/tutor";
import { HideAmounts } from "@/components/tutor/hide-amounts";
import { formatMoney } from "@/lib/money/decimal";

import { isProblem, loadEarnings } from "../_lib/t4-data";
import { LedgerTable, RollUpTable, TotalsStrip, longDate } from "../_lib/t4-view";

export const metadata: Metadata = { title: "Earnings" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

/**
 * Phase T4's session ledger.
 *
 * The whole page answers one question — "why is this amount" — without anybody
 * having to be asked. Every line carries its gross, the rate applied to it,
 * where that rate came from, what was taken and what is left, and the ledger
 * reference the figure can be traced to. The three roll-ups underneath are the
 * same rows grouped, so they cannot disagree with the lines above them.
 *
 * Rendered on the server, so a `Prisma.Decimal` never has to be serialised to
 * the browser and is never turned into a float on the way.
 */
/**
 * One headline figure: the label the e2e reconciliation reads (`.ac-section`),
 * the amount beside it (`.ac-num`), and a plain line saying what it counts.
 *
 * Not `MetricRail`: the e2e spec adds the four of these up by label, and finds
 * each figure as the `.ac-num` next to its `.ac-section`.
 */
function Headline({ label, value, hint, href }: { label: string; value: string; hint: ReactNode; href?: string }) {
  const body = (
    <>
      <span className="ac-section block">{label}</span>
      <span
        className="ac-num tu-fig mt-1.5 block break-words text-[20px] font-medium leading-7 sm:text-[24px] sm:leading-8 xl:text-[28px]"
        style={{ color: "var(--ac-navy-900)" }}
        data-money=""
      >
        {value}
      </span>
      <span className="mt-1 block text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
        {hint}
      </span>
    </>
  );
  const shared = "block h-full min-w-0 px-4 py-4 md:px-5";
  return href ? (
    <Link href={href} className={`${shared} tu-row-link`}>
      {body}
    </Link>
  ) : (
    <div className={shared}>{body}</div>
  );
}

const earningsNav = <GroupNav group="earnings" label="Earnings sections" />;

export default async function TutorEarningsPage() {
  const result = await loadEarnings();

  if (isProblem(result)) {
    return (
      <div className="flex flex-col gap-6 md:gap-8">
        <PageTitle title="Earnings" lede="What you have earned, what has been paid, and the working behind both.">
          {earningsNav}
        </PageTitle>
        {result.problem === "not-migrated" ? (
          <NotMigrated what={result.what} />
        ) : (
          <EmptyInvite title="We cannot find your tutor profile">
            This page reads the earnings attached to your tutor profile, and your login is not linked to one yet.
            Operations can connect them.
          </EmptyInvite>
        )}
      </div>
    );
  }

  const { ledger, history, reliability, from, to, identity } = result;
  const currency = ledger.currency;

  const settled = ledger.byState.paid.sessions;

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title="Earnings"
        lede={`Every class and payment from ${longDate(from)} to ${longDate(to)}, with the fee applied to each one and why.`}
        actions={
          <>
            <HideAmounts />
            <Link href="/tutor/policy" {...tutorButton("ghost")}>
              <ScrollText className="size-4" aria-hidden /> Payout policy
            </Link>
          </>
        }
      >
        {earningsNav}
      </PageTitle>

      {/* Paid + in a statement + not yet in one IS the 12-month total: every
          line is in exactly one of the three. Pending is ink, not orange — it
          is money on its way, not something to fix. */}
      <section aria-label="Your earnings at a glance" className="tu-panel overflow-hidden">
        <div className="-ml-px -mt-px grid grid-cols-2 xl:grid-cols-4">
          {[
            {
              id: "paid",
              label: "Paid out",
              value: formatMoney(ledger.byState.paid.net, currency),
              hint: `In your account · ${settled} ${settled === 1 ? "line" : "lines"}`,
              href: "/tutor/payouts",
            },
            {
              id: "in-payout",
              label: "In a statement",
              value: formatMoney(ledger.byState["in-payout"].net, currency),
              hint: "Approved, transfer on its way",
              href: "/tutor/payouts",
            },
            {
              id: "pending",
              label: "Not yet in a statement",
              value: formatMoney(ledger.byState.pending.net, currency),
              hint: "Taught, waiting for the next payout run",
            },
            {
              id: "total",
              label: "Last 12 months",
              value: formatMoney(ledger.totals.net, currency),
              hint: (
                <>
                  What you keep, after <span data-money="">{formatMoney(ledger.totals.commission, currency)}</span> in
                  fees
                </>
              ),
            },
          ].map(({ id, ...figure }) => (
            <div key={id} className="min-w-0 border-l border-t" style={{ borderColor: "var(--ac-line)" }}>
              <Headline {...figure} />
            </div>
          ))}
        </div>
      </section>

      <Section
        label="Every line"
        action={
          <span className="text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            <span className="tu-fig">{ledger.rows.length}</span> {ledger.rows.length === 1 ? "line" : "lines"}, newest
            first
          </span>
        }
      >
        <div className="flex flex-col gap-3">
          <LedgerTable
            rows={ledger.rows}
            currency={currency}
            empty={
              <EmptyInvite
                title="Nothing earned in the last 12 months"
                action={
                  <Link href="/tutor/schedule" {...tutorButton("primary")}>
                    See your classes
                  </Link>
                }
              >
                A line appears here the day a student pays you, and again each time you mark a package class taught.
                Until then there is nothing to show — not a figure of zero, simply no lines yet.
              </EmptyInvite>
            }
          />
          {ledger.rows.length > 0 && (
            <Panel>
              <TotalsStrip totals={ledger.totals} currency={currency} label="Last 12 months" />
            </Panel>
          )}
        </div>
      </Section>

      {ledger.rows.length > 0 && (
        <>
          <Section label="Month by month">
            <RollUpTable rows={history.byMonth} currency={currency} heading="Month" />
          </Section>

          <div className="grid min-w-0 grid-cols-1 gap-6 md:gap-8 xl:grid-cols-2">
            <Section label="By student">
              <RollUpTable rows={history.byStudent} currency={currency} heading="Student" />
            </Section>
            <Section label="By subject">
              <RollUpTable rows={history.bySubject} currency={currency} heading="Subject" />
            </Section>
          </div>
        </>
      )}

      {reliability.overall ? (
        <StandingPanel
          label="Paid on time"
          measures={[reliability.overall, ...reliability.byStudent.slice(0, 8)].map((row) => ({
            id: row.key,
            kind: "track" as const,
            label: row.label,
            value: row.percent,
            tone: row.percent >= 90 ? ("ok" as const) : row.percent >= 70 ? ("warn" as const) : ("danger" as const),
            note: `Paid by the due date on ${row.onTime} of ${row.counted} ${row.counted === 1 ? "bill" : "bills"}`,
          }))}
        />
      ) : (
        <Section label="Paid on time">
          <Panel className="px-4 py-4 md:px-5">
            <p className="max-w-[68ch]" style={{ color: "var(--ac-ink-2)" }}>
              Nothing billed to your students since {longDate(from)} has been paid or fallen due yet, so there is no
              on-time record to show. Each bill counts here once it is paid, or once its due date has passed.
            </p>
          </Panel>
        </Section>
      )}

      <Section label="How the fee is worked out">
        <Panel className="flex flex-col gap-3 px-4 py-4 md:px-5">
          <p className="max-w-[68ch]" style={{ color: "var(--ac-ink-2)" }}>
            IB Gram takes a commission on each line, set by a rule that can be global, or specific to your city, your
            subject or to you. The rate on every line above is the rate that was actually applied to it on the day it
            was earned — not today&apos;s rate, and not a rate worked out again for display. A rule that changes on the
            15th does not re-price the first half of the month.
          </p>
          <p className="max-w-[68ch]" style={{ color: "var(--ac-ink-2)" }}>
            If a line looks wrong, open <strong style={{ color: "var(--ac-ink)" }}>Query this line</strong> on it. That sends finance the line, its
            figures and the rate, as a thread in your messages — {identity.displayName}, you do not need to email
            anyone.
          </p>
        </Panel>
      </Section>
    </div>
  );
}
