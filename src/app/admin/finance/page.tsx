import type { ReactNode } from "react";

import { prisma } from "@/lib/db";
// `formatRate` renders a ratio or an em dash, which is exactly what every
// figure on this page needs. Borrowed from the funnel rather than copied:
// two implementations of "what does 0.4012 look like" eventually disagree,
// and the funnel page is the worked example this one is modelled on.
import { formatRate } from "@/lib/leads/funnel";
import { formatMoney, type Money } from "@/lib/money/decimal";
import { BASE_CURRENCY, toBaseMany } from "@/lib/money/fx";
import {
  DEFERRED_REVENUE_ACCOUNT,
  ageInvoices,
  abandonedCheckouts,
  collectionRate,
  groupRevenue,
  lifetimeValue,
  monthKey,
  monthLabel,
  packageRevenue,
  ratioOf,
  recognisedIn,
  refundRate,
  REVENUE_FACETS,
  type RevenueFacet,
  type RevenueRow,
} from "@/lib/money/insights";

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader } from "../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../_lib/access";
import { FINANCE_CAPABILITIES } from "../_lib/capabilities";
import { MetricRail, Panel, Section } from "../_ui/page-shell";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { TrackMeter } from "../_ui/marks";

export const dynamic = "force-dynamic";
export const metadata = { title: "Finance | IB Gram Admin" };

/**
 * Finance insights. A thin renderer over `src/lib/money/insights.ts`.
 *
 * Every figure on this page is computed by a pure function with a hand-worked
 * fixture behind it, because these are the numbers somebody plans hiring
 * against. Nothing is calculated here: this file queries, shapes rows, and
 * says what each number means. If an amount appears to be arithmetic in this
 * file, it is a bug.
 *
 * **Gated on `money.view`, not `analytics.view`.** `analytics.view` is in the
 * manager baseline and `money.view` is not — see LEVEL_BASELINE in
 * capabilities.ts — so gating on analytics would hand every manager revenue
 * per tutor, refund rates and per-student LTV. That is precisely the
 * disclosure `money.view` exists to control, and this page is a money page
 * wearing a report's clothes.
 *
 * **Each section loads and fails on its own.** The Phase 5 tables do not exist
 * on every environment yet (production has `Payment` but not `Invoice`,
 * `Refund`, `TuitionPackage` or `LedgerEntry`), so one `findMany` in a
 * `Promise.all` would take the whole page down with a P2021. A gate reading an
 * unmigrated table has 500'd every admin page in this console once already.
 */

const MIGRATION_SENTENCE = "Apply the Phase 5 money migration.";

type Loaded<T> = { data: T; error: string | null };

/**
 * Run one query, and turn a missing table into a sentence rather than a 500.
 *
 * Narrow on purpose: `isMissingTableError` matches P2021/42P01 by CODE, so a
 * dropped connection or a permissions failure still surfaces as itself. A
 * blanket catch here would report "not migrated yet" for an outage, and
 * somebody would go and run a migration that was already applied.
 */
async function load<T>(what: string, run: () => Promise<T>, fallback: T): Promise<Loaded<T>> {
  try {
    return { data: await run(), error: null };
  } catch (error) {
    return {
      data: fallback,
      error: isMissingTableError(error)
        ? `${what} are not available on this environment yet. ${MIGRATION_SENTENCE}`
        : error instanceof Error
          ? error.message
          : `Could not read ${what.toLowerCase()}.`,
    };
  }
}

/**
 * Where each facet's value actually comes from.
 *
 * Shown under the tabs, not buried in a tooltip. Three of these four facets
 * are joins onto something other than the Payment row, so a reader who assumes
 * "revenue by city" covers every rupee will be wrong — and will be wrong in
 * the direction of closing a city that simply has no tutor locations recorded.
 */
const FACETS: Array<{ key: RevenueFacet; label: string; note: string }> = [
  {
    key: "city",
    label: "City",
    note:
      "Payment has no city column. City is the paying tutor's active location with the highest priority, so a payment with no tutor — or a tutor with no recorded location — has none.",
  },
  {
    key: "subject",
    label: "Subject",
    note:
      "Subject comes from a TuitionPackage linked to the payment. A one-off payment taken without a package carries no subject at all.",
  },
  {
    key: "tutor",
    label: "Tutor",
    note:
      "Grouped by Payment.tutorId and labelled with the name stored on the row, so two tutors who share a display name stay two rows.",
  },
  {
    key: "source",
    label: "Source",
    note:
      "Nothing links a Payment to the enquiry it came from, so this is the gateway instrument the money arrived by — not where the student came from. The acquisition split lives on /admin/funnel.",
  },
];

const FACET_KEYS = new Set<string>(REVENUE_FACETS);

/**
 * A bar length, as a percentage.
 *
 * TrackMeter draws a width and a width cannot be a Decimal, so SOMETHING has
 * to become a number here. It is the ratio, never the amount: `ratioOf`
 * divides in Decimal and hands back a share, which is the one conversion the
 * money rules allow. `Number(amount)` would put a float on screen beside a
 * Decimal total and they would eventually disagree in the last paisa.
 */
function meterPercent(part: Money, whole: Money): number {
  return (ratioOf(part, whole) ?? 0) * 100;
}

/**
 * `currency` travels on the ROW, not closed over by the column.
 *
 * The public /payment endpoint lets the payer pick any of ~160 ISO currencies
 * (see CURRENCIES in payment-options.ts) and `Payment.currency` carries no
 * schema default, so a non-INR row is a supported state rather than bad data.
 * These column definitions are module constants and cannot see the page's
 * detected currency, so an omitted argument silently fell back to INR — the
 * metric rail said "$12,000.00" and this table said "₹12,000.00" for the same
 * money.
 */
const REVENUE_COLUMNS: Array<LedgerColumn<{
  key: string;
  label: string;
  amount: Money;
  count: number;
  share: number | null;
  currency: string;
}>> = [
  { key: "label", header: "Group", width: "18rem", primary: true, cell: (row) => row.label },
  {
    key: "amount",
    header: "Revenue",
    width: "13rem",
    align: "right",
    cell: (row) => formatMoney(row.amount, row.currency),
  },
  { key: "count", header: "Payments", width: "9rem", align: "right", cell: (row) => row.count },
  {
    key: "share",
    header: "Share",
    width: "11rem",
    align: "right",
    cell: (row) => (
      <>
        {formatRate(row.share)}
        <TrackMeter value={(row.share ?? 0) * 100} tone="info" className="mt-1" />
      </>
    ),
  },
];

const AGEING_COLUMNS: Array<LedgerColumn<{
  key: string;
  label: string;
  amount: Money;
  count: number;
  share: number | null;
  currency: string;
}>> = [
  { key: "label", header: "Age", width: "14rem", primary: true, cell: (row) => row.label },
  { key: "count", header: "Invoices", width: "9rem", align: "right", cell: (row) => row.count },
  {
    key: "amount",
    header: "Unpaid",
    width: "13rem",
    align: "right",
    cell: (row) => formatMoney(row.amount, row.currency),
  },
  {
    key: "share",
    header: "Share of unpaid",
    width: "12rem",
    align: "right",
    cell: (row) => (
      <>
        {formatRate(row.share)}
        <TrackMeter
          value={(row.share ?? 0) * 100}
          tone={row.key === "90+" ? "danger" : row.key === "current" ? "ok" : "warn"}
          className="mt-1"
        />
      </>
    ),
  },
];

const MONTH_COLUMNS: Array<LedgerColumn<{
  month: string;
  label: string;
  amount: Money;
  sessions: number;
  peak: Money;
  currency: string;
}>> = [
  { key: "label", header: "Month", width: "10rem", primary: true, cell: (row) => row.label },
  {
    key: "sessions",
    header: "Sessions delivered",
    width: "12rem",
    align: "right",
    cell: (row) => row.sessions,
  },
  {
    key: "amount",
    header: "Recognised",
    width: "13rem",
    align: "right",
    cell: (row) => formatMoney(row.amount, row.currency),
  },
  {
    key: "track",
    header: "vs best month",
    width: "11rem",
    align: "right",
    cell: (row) => <TrackMeter value={meterPercent(row.amount, row.peak)} tone="ok" />,
  },
];

/** A sentence under a section heading. */
function Note({ children, tone = "ink" }: { children: ReactNode; tone?: "ink" | "warn" }) {
  return (
    <p
      style={{
        marginBottom: "10px",
        fontSize: "var(--ac-text-sm)",
        lineHeight: 1.5,
        color: tone === "warn" ? "var(--ac-warn)" : "var(--ac-ink-2)",
        fontWeight: tone === "warn" ? 600 : 400,
      }}
    >
      {children}
    </p>
  );
}

/** Every read the page makes. The facet tabs only regroup the same rows. */
async function readFinance() {
  /**
   * Every payment, not just the paid ones.
   *
   * The abandoned-checkout rate needs the attempts that failed in its
   * denominator, and `groupRevenue` is given only the paid subset below. No
   * `take`: the breakdown is asserted to sum to the total, and a page limit
   * would cut the tail before it was summed.
   *
   * No `packages` relation in the select, deliberately — TuitionPackage may
   * not exist yet, and including the join would make this query fail with it.
   */
  const payments = await load(
    "Payments",
    () =>
      prisma.payment.findMany({
        select: {
          id: true,
          status: true,
          amount: true,
          currency: true,
          paymentMethod: true,
          studentId: true,
          tutorId: true,
          tutorName: true,
          // The conversion date: a payment converts at the rate that applied
          // when it was taken, not at today's.
          paidAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
      }),
    [],
  );

  const paid = payments.data.filter((row) => row.status === "paid");
  const paidIds = paid.map((row) => row.id);
  const tutorIds = [...new Set(paid.flatMap((row) => (row.tutorId ? [row.tutorId] : [])))];

  // One read at a time, not five at once: together they could take every
  // connection in a small pool, and every student and tutor request would
  // queue behind this page.

  // Subject per payment, via the package it bought.
  const subjects = await load(
    "Packages",
    async () => {
      const map = new Map<string, string>();
      if (paidIds.length === 0) return map;
      const rows = await prisma.tuitionPackage.findMany({
        where: { paymentId: { in: paidIds } },
        select: { paymentId: true, subject: true },
      });
      for (const row of rows) {
        if (row.paymentId && row.subject?.trim()) map.set(row.paymentId, row.subject.trim());
      }
      return map;
    },
    new Map<string, string>(),
  );

  /**
   * City per tutor, from the tutor's locations.
   *
   * A tutor has MANY locations, so one has to be chosen or the revenue would
   * be counted once per city the tutor covers. Highest `priority` wins, ties
   * break alphabetically — arbitrary, but deterministic, which is what stops
   * the same tutor moving city between two page loads.
   */
  const cities = await load(
    "Tutor locations",
    async () => {
      const map = new Map<string, string>();
      if (tutorIds.length === 0) return map;
      const rows = await prisma.tutorLocation.findMany({
        where: { tutorId: { in: tutorIds }, isActive: true },
        select: { tutorId: true, cityName: true, priority: true },
        orderBy: [{ priority: "desc" }, { cityName: "asc" }],
      });
      for (const row of rows) {
        if (!map.has(row.tutorId) && row.cityName?.trim()) {
          map.set(row.tutorId, row.cityName.trim());
        }
      }
      return map;
    },
    new Map<string, string>(),
  );

  const invoices = await load(
    "Invoices",
    () => prisma.invoice.findMany({ select: { status: true, amount: true, tax: true, dueAt: true } }),
    [],
  );

  const refunds = await load("Refunds", () => prisma.refund.findMany({ select: { status: true, amount: true } }), []);

  // Only the account package recognition touches. The month-by-month figure
  // is these rows; see `packageRevenue` for why a counter cannot replace them.
  const entries = await load(
    "Ledger entries",
    () =>
      prisma.ledgerEntry.findMany({
        where: { account: DEFERRED_REVENUE_ACCOUNT, refType: "TuitionPackage" },
        select: { entryDate: true, account: true, debit: true, credit: true, refType: true },
      }),
    [],
  );

  /**
   * Converted to INR before anything is summed.
   *
   * This page added USD, SAR and INR together and printed a rupee sign on the
   * result: 34,003 INR + 375 USD + 2,654 SAR reported as "Rs 37,032" when the
   * real figure is about Rs 135,600. The banner below said the totals were
   * wrong and asked the reader to treat them as a count — honest, and still a
   * wrong number as the headline.
   *
   * `toBaseMany` shares one rate cache between the headline and the
   * breakdown, so a rate is not looked up twice.
   */
  const convertedPayments = await toBaseMany(
    paid.map((row) => ({
      amount: row.amount,
      currency: row.currency,
      on: row.paidAt ?? row.createdAt,
    })),
  );

  return { payments, paid, subjects, cities, invoices, refunds, entries, convertedPayments };
}

/**
 * The reads, shared for 60 s by every facet tab and every viewer holding the
 * same finance capabilities, and started once: a burst of refreshes waits on
 * the read already running instead of starting its own. A failed read is
 * served for the minute too, as on the overview, so refreshing during an
 * outage does not repeat it.
 *
 * Keyed by the finance capabilities held, never one entry for the process: a
 * cache that outlives the request must not hand rows read for one set of
 * rights to someone holding another. Today every key reads the same rows; the
 * key is what keeps that true the day a read starts depending on them. Six
 * capabilities bound it at 64 entries.
 *
 * In memory rather than `unstable_cache`, which stores JSON capped at 2 MB an
 * entry: these rows are every payment ever taken, with Decimal amounts and
 * Maps that JSON would flatten.
 *
 * ponytail: per process; move to a tagged unstable_cache once this reads SQL
 * aggregates instead of rows.
 */
const FINANCE_TTL_MS = 60_000;
const financeReads = new Map<string, { at: number; reads: ReturnType<typeof readFinance> }>();

function cachedFinanceReads(held: ReadonlySet<string>): ReturnType<typeof readFinance> {
  const key = [...FINANCE_CAPABILITIES].filter((capability) => held.has(capability)).join(",");
  const cached = financeReads.get(key);
  if (cached && Date.now() - cached.at < FINANCE_TTL_MS) return cached.reads;
  const fresh = { at: Date.now(), reads: readFinance() };
  financeReads.set(key, fresh);
  return fresh.reads;
}

export default async function FinancePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireCapability("money.view");

  // One clock for the whole page: ageing buckets and "this month" must agree
  // with each other, and they cannot if each reads the time for itself.
  const now = new Date();
  const query = await searchParams;

  const requested = typeof query.by === "string" ? query.by : "";
  const by: RevenueFacet = FACET_KEYS.has(requested) ? (requested as RevenueFacet) : "city";
  const facet = FACETS.find((option) => option.key === by)!;

  const { payments, paid, subjects, cities, invoices, refunds, entries, convertedPayments } =
    await cachedFinanceReads(ctx.capabilities);

  const unconvertible = convertedPayments.filter((entry) => entry.converted === null).length;
  const approximateRows = convertedPayments.filter((entry) => entry.converted?.approximate).length;

  const revenueRows: RevenueRow[] = paid.flatMap((row, index) => {
    const converted = convertedPayments[index]?.converted;
    // A row with no usable rate is left OUT and counted in `unconvertible`,
    // which the banner reports. Including it at face value would be the
    // original bug; dropping it silently would understate the total without
    // saying so.
    if (!converted) return [];
    return [
      {
        amount: converted.value,
        city: row.tutorId ? (cities.data.get(row.tutorId) ?? null) : null,
        subject: subjects.data.get(row.id) ?? null,
        tutor: row.tutorName,
        tutorId: row.tutorId,
        source: row.paymentMethod,
      },
    ];
  });

  const revenue = groupRevenue(revenueRows, by);
  const collection = collectionRate(invoices.data);
  const ageing = ageInvoices(invoices.data, now);
  const refunded = refundRate(revenue.total, refunds.data);
  // Converted too: lifetime value summed across currencies had the same defect.
  const ltv = lifetimeValue(
    paid.flatMap((row, index) => {
      const converted = convertedPayments[index]?.converted;
      return converted ? [{ studentId: row.studentId, amount: converted.value }] : [];
    }),
  );
  const abandoned = abandonedCheckouts(payments.data);
  const packages = packageRevenue(entries.data);
  const thisMonth = recognisedIn(packages, monthKey(now));

  // More than one currency summed into one total is a meaningless total. The
  // schema defaults every money column to INR, so this is a warning rather
  // than a feature — but a silent mixed-currency sum is the worse outcome.
  const currencies = [...new Set(payments.data.map((row) => row.currency).filter(Boolean))];
  // Every figure on this page is converted, so the label is the base currency
  // — not "whatever the first row happened to be denominated in".
  const currency = BASE_CURRENCY;

  // The best month, so each bar is read against the series rather than against
  // an invented ceiling. Compared in Decimal, like every other amount here.
  const peak = packages.months.reduce(
    (best, month) => (month.amount.greaterThan(best) ? month.amount : best),
    packages.months[0]?.amount ?? packages.recognised,
  );

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Money"
        title="Finance insights"
        description="Revenue, collection, refunds, lifetime value and recognised package revenue. Every figure is computed by a tested pure function and states what it means — including where it is partial."
      />

      <MetricRail
        metrics={[
          { label: "Revenue (paid)", value: formatMoney(revenue.total, currency), href: "/admin/payments" },
          { label: "Collection rate", value: formatRate(collection.rate) },
          { label: "Refund rate", value: formatRate(refunded.rate) },
          { label: "LTV per student", value: ltv.average ? formatMoney(ltv.average, currency) : "—" },
          {
            label: `Recognised, ${monthLabel(now)}`,
            value: thisMonth ? formatMoney(thisMonth, currency) : "—",
          },
          { label: "Abandoned", value: formatMoney(abandoned.value, currency) },
        ]}
      />

      {payments.error && (
        <Panel>
          <Note tone="warn">
            {payments.error} Every figure on this page is zero or blank until payments can be read.
          </Note>
        </Panel>
      )}

      {currencies.length > 1 && (
        <Panel>
          {/* This used to say the totals were wrong and ask the reader to
              treat them as a count. That was honest about a broken number and
              still left it on screen as the headline. The figures are now
              converted, so the note says what was done instead. */}
          <Note tone={unconvertible > 0 ? "warn" : "ink"}>
            Payments are taken in {currencies.length} currencies ({currencies.join(", ")}). Every
            figure here is converted to {BASE_CURRENCY} at the rate that applied on the day the
            money arrived.
            {approximateRows > 0 && (
              <>
                {" "}
                {approximateRows} payment{approximateRows === 1 ? " used a rate" : "s used rates"}{" "}
                recorded after {approximateRows === 1 ? "its" : "their"} own date, so{" "}
                {approximateRows === 1 ? "that figure is" : "those figures are"} close rather than
                exact.
              </>
            )}
            {unconvertible > 0 && (
              <>
                {" "}
                <strong>
                  {unconvertible} payment{unconvertible === 1 ? " has" : "s have"} no exchange rate
                  and {unconvertible === 1 ? "is" : "are"} excluded from every total below.
                </strong>{" "}
                Load rates to include {unconvertible === 1 ? "it" : "them"}.
              </>
            )}
          </Note>
        </Panel>
      )}

      <Section label={`Revenue by ${facet.label.toLowerCase()}`}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "10px" }}>
          {FACETS.map((option) => (
            <a
              key={option.key}
              href={`/admin/finance?by=${option.key}`}
              style={{
                padding: "4px 10px",
                borderRadius: "var(--ac-radius-sm)",
                border: "1px solid var(--ac-line-strong)",
                fontSize: "var(--ac-text-xs)",
                fontWeight: 600,
                textDecoration: "none",
                background: option.key === by ? "var(--ac-navy-500)" : "var(--ac-surface)",
                color: option.key === by ? "var(--ac-ink-on-fill)" : "var(--ac-ink-2)",
              }}
            >
              {option.label}
            </a>
          ))}
        </div>

        <Note>
          Paid payments only — {paid.length} of {payments.data.length} rows. {facet.note}
        </Note>

        {revenue.coverage !== null && revenue.coverage < 1 && (
          <Note tone="warn">
            This grouping is partial: {formatRate(revenue.coverage)} of{" "}
            {formatMoney(revenue.total, currency)} carries a {facet.label.toLowerCase()}. The
            remaining {formatMoney(revenue.unattributed, currency)} across {revenue.unattributedRows}{" "}
            payment(s) is shown as &ldquo;Not recorded&rdquo; rather than hidden, so the column still
            adds up to the total.
          </Note>
        )}

        {subjects.error && by === "subject" && <Note tone="warn">{subjects.error}</Note>}
        {cities.error && by === "city" && <Note tone="warn">{cities.error}</Note>}

        <Ledger
          caption={`Revenue by ${facet.label.toLowerCase()}`}
          columns={REVENUE_COLUMNS}
          rows={revenue.groups.map((group) => ({ ...group, currency }))}
          getRowKey={(row) => row.key}
          empty={{
            title: "No revenue yet",
            detail: "This fills from Payment rows whose status is paid.",
          }}
        />
      </Section>

      <Section label="Collection and ageing">
        <Note>
          Collection rate is collected over issued, by value, counting{" "}
          <strong>amount + tax</strong> because that is what the payer was asked for. Draft invoices
          are excluded (nobody has been asked yet) and void ones too (the demand was withdrawn). It
          reads &ldquo;—&rdquo;, not 0%, when nothing has been issued.
        </Note>
        {invoices.error ? (
          <Panel>
            <Note tone="warn">{invoices.error}</Note>
          </Panel>
        ) : (
          <>
            <Panel>
              <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
                {formatMoney(collection.collected, currency)} collected of{" "}
                {formatMoney(collection.issued, currency)} issued across {collection.issuedCount}{" "}
                invoice(s) — {formatRate(collection.rate)}.{" "}
                {formatMoney(collection.outstanding, currency)} outstanding.
              </p>
              <TrackMeter
                value={(collection.rate ?? 0) * 100}
                tone={collection.rate === null ? "info" : collection.rate < 0.8 ? "warn" : "ok"}
                className="mt-2"
              />
            </Panel>

            <Note>
              Ageing covers <strong>issued</strong> invoices only, bucketed by whole days past{" "}
              <code>dueAt</code>: current (not yet due), 1–30, 31–60, 61–90 and 90+, each edge
              inclusive. The sixth bucket is ours: <code>dueAt</code> is nullable, and an invoice
              with no due date is not &ldquo;current&rdquo; — nothing is known about when it falls
              due — so it is filed separately rather than read as fresh.
            </Note>

            <Ledger
              caption="Unpaid invoices by age"
              columns={AGEING_COLUMNS}
              rows={ageing.buckets.map((bucket) => ({
                ...bucket,
                share: ratioOf(bucket.amount, ageing.total),
                currency,
              }))}
              getRowKey={(row) => row.key}
              getRowState={(row) =>
                row.count === 0 ? "idle" : row.key === "90+" ? "danger" : row.key === "current" ? "done" : "attention"
              }
              empty={{ title: "Nothing unpaid", detail: "No issued invoice is waiting for money." }}
            />

            <Note>
              {formatMoney(ageing.overdue, currency)} is past due across {ageing.overdueCount}{" "}
              invoice(s), out of {formatMoney(ageing.total, currency)} unpaid in total.
            </Note>
          </>
        )}
      </Section>

      <Section label="Refunds">
        <Note>
          Refund rate is settled refund value over paid revenue, <strong>by value and not by
          count</strong>: one large refund matters more than several small ones, and a count-based
          rate says the opposite. Only <code>settled</code> refunds count — a requested or approved
          one is an intention, and a failed one never moved money.
        </Note>
        {refunds.error ? (
          <Panel>
            <Note tone="warn">{refunds.error}</Note>
          </Panel>
        ) : (
          <Panel>
            <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
              {formatMoney(refunded.refunded, currency)} refunded across {refunded.settledCount}{" "}
              settled refund(s), against {formatMoney(refunded.paid, currency)} paid —{" "}
              {formatRate(refunded.rate)}.
            </p>
            {refunded.inFlightCount > 0 && (
              <p style={{ marginTop: "6px", fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
                A further {formatMoney(refunded.inFlight, currency)} across {refunded.inFlightCount}{" "}
                refund(s) is requested or approved but not yet settled. It is not in the rate above,
                because that money has not left.
              </p>
            )}
            <TrackMeter
              value={(refunded.rate ?? 0) * 100}
              tone={refunded.rate === null ? "info" : refunded.rate > 0.05 ? "danger" : "ok"}
              className="mt-2"
            />
          </Panel>
        )}
      </Section>

      <Section label="Lifetime value">
        <Note>
          Average total paid per student, from <code>Payment.studentId</code>. It reads
          &ldquo;—&rdquo;, not ₹0, when nothing can be attributed.
        </Note>
        <Panel>
          <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
            {ltv.average ? formatMoney(ltv.average, currency) : "—"} per student —{" "}
            {formatMoney(ltv.attributed, currency)} across {ltv.students} student(s).
          </p>
          {ltv.excludedRows > 0 && (
            <p style={{ marginTop: "6px", fontSize: "var(--ac-text-sm)", color: "var(--ac-warn)", fontWeight: 600 }}>
              {ltv.excludedRows} paid payment(s) worth {formatMoney(ltv.excludedAmount, currency)}{" "}
              have no student attached and are excluded. Payment identified its payer by a name and
              an email string until Phase 5, so historic rows cannot be linked with confidence and a
              wrong link is worse than a null — but it means this average covers{" "}
              {formatMoney(ltv.attributed, currency)} of{" "}
              {formatMoney(revenue.total, currency)} earned.
            </p>
          )}
        </Panel>
      </Section>

      <Section label="Abandoned checkouts">
        <Note>
          A <code>Payment</code> row that never reached <code>paid</code>, with the value it would
          have carried. Split by status because the two need different work: a pending row may still
          complete and is worth a nudge, a failed one is a card or gateway problem. The rate is by
          count — an abandoned checkout is a funnel event, and the money attached to it was never
          real.
        </Note>
        <Panel>
          <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
            {abandoned.count} of {abandoned.attempts} checkout(s) never completed —{" "}
            {formatRate(abandoned.rate)}, worth {formatMoney(abandoned.value, currency)}.
          </p>
          <p style={{ marginTop: "6px", fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
            Still open: {abandoned.pending.count} worth{" "}
            {formatMoney(abandoned.pending.value, currency)}. Declined: {abandoned.failed.count}{" "}
            worth {formatMoney(abandoned.failed.value, currency)}.
          </p>
        </Panel>
      </Section>

      <Section label="Recognised from packages (MRR)">
        <Note>
          Package revenue is recognised <strong>as the sessions are taught</strong>, never on the day
          the package sold. Each month here is the sum of the deferred-revenue debits the ledger
          wrote when a session was delivered — <code>ratePerSession × sessions delivered</code> — so
          it can be re-derived from the entries rather than trusted. Booking the full package value
          at sale would show one brilliant month and dead months either side, from the same teaching.
        </Note>
        {entries.error ? (
          <Panel>
            <Note tone="warn">{entries.error}</Note>
          </Panel>
        ) : (
          <>
            <Panel>
              <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
                {formatMoney(packages.recognised, currency)} recognised across {packages.sessions}{" "}
                delivered session(s), from {formatMoney(packages.sold, currency)} of packages sold.{" "}
                {formatMoney(packages.deferredBalance, currency)} is still deferred — teaching that
                has been paid for and not yet delivered.
              </p>
              {packages.deferredBalance.isNegative() && (
                <p style={{ marginTop: "6px", color: "var(--ac-danger)", fontWeight: 600, fontSize: "var(--ac-text-sm)" }}>
                  More has been recognised than was ever sold. A session delivery has been posted
                  against a package whose sale was not booked — do not plan against these months
                  until that is resolved.
                </p>
              )}
            </Panel>

            <Ledger
              caption="Recognised package revenue by month"
              columns={MONTH_COLUMNS}
              rows={packages.months.map((month) => ({ ...month, peak, currency }))}
              getRowKey={(row) => row.month}
              empty={{
                title: "No sessions recognised yet",
                detail:
                  "This fills as package sessions are delivered and the ledger records them. A package that has sold but not been taught shows as deferred above, not here.",
              }}
            />
          </>
        )}
      </Section>
    </AdminShell>
  );
}
