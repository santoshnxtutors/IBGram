import Link from "next/link";
import { prisma } from "@/lib/db";
import { add, formatMoney, round, toMoney } from "@/lib/money/decimal";
import { AdminShell } from "../_components/AdminShell";
import { AdminCard, AdminEmptyState, AdminMetricCard, AdminPageHeader } from "../_components/AdminPrimitives";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { Timestamp } from "../_ui/marks";
import { can, requireCapability } from "../_lib/access";
import {
  MANUAL_METHODS,
  listPayments,
  remainingRefundable,
  studentSide,
  totalsByCurrency,
  tutorSide,
  type PaymentRow,
  type PersonSide,
} from "../_lib/payments";
import { PaymentRowActions, RecordPaymentPanel, SendInvoicesPanel } from "./PaymentsDesk";
import { readMonthlySetting } from "../_lib/invoice-mail";
import { activeViewIdFrom } from "../_lib/saved-views";
import { getSurface } from "../_lib/surfaces";
import { FilterChips } from "../_ui/FilterChips";
import { FilterButton } from "../_ui/FilterSheet";
import {
  FILTER_PARAM,
  parseFilters,
  serialiseFilters,
  toPrismaWhere,
  validateFilters,
  type FilterClause,
} from "../_ui/ledger-filters";
import { SurfaceViewTabs } from "../_ui/SurfaceViewTabs";

export const dynamic = "force-dynamic";

const PAYMENT_FIELDS = getSurface("payments")?.filterFields ?? [];

const STATUS_STYLE = {
  paid: "bg-[var(--ac-ok-50)] text-[var(--ac-ok)]",
  pending: "bg-[var(--ac-warn-50)] text-[var(--ac-warn)]",
  failed: "bg-[var(--ac-danger-50)] text-[var(--ac-danger)]",
} as const;

const CARDS = [
  { status: "paid", label: "Paid", tone: "emerald" },
  { status: "pending", label: "Pending", tone: "amber" },
  { status: "failed", label: "Failed", tone: "sky" },
] as const;

const FIELD =
  "min-w-0 rounded-[var(--ac-radius-sm)] border px-2.5 py-1.5 text-[length:var(--ac-text-sm)]";
const FIELD_STYLE = { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" };
const BUTTON =
  "rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-semibold";
const BUTTON_STYLE = { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-navy-500)" };

const DATE_KEYS = ["month", "from", "to"] as const;
const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Midnight of a calendar day in India, where the business keeps its books. */
function istDay(day: string): Date | null {
  const at = new Date(`${day}T00:00:00+05:30`);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * The period from `?month=YYYY-MM`, or `?from=` / `?to=` (days, both
 * inclusive). Month wins when both are sent. Matches the Date column: the paid
 * time, or the created time for a row never paid.
 */
function datePeriod(query: Record<string, string | string[] | undefined>) {
  const pick = (key: string) => (typeof query[key] === "string" ? (query[key] as string) : "");
  const month = MONTH_RE.exec(pick("month"));
  let gte: Date | null = null;
  let lt: Date | null = null;
  let label = "";
  const params: Record<string, string> = {};
  if (month) {
    const [, y, m] = month;
    const next = m === "12" ? `${Number(y) + 1}-01` : `${y}-${String(Number(m) + 1).padStart(2, "0")}`;
    gte = istDay(`${y}-${m}-01`);
    lt = istDay(`${next}-01`);
    label = new Date(Number(y), Number(m) - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
    params.month = month[0];
  } else {
    const from = DAY_RE.test(pick("from")) ? istDay(pick("from")) : null;
    const to = DAY_RE.test(pick("to")) ? istDay(pick("to")) : null;
    if (from) (gte = from), (params.from = pick("from"));
    if (to) (lt = new Date(to.getTime() + 86_400_000)), (params.to = pick("to"));
    const day = (d: string) => istDay(d)!.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
    label = from && to ? `${day(pick("from"))} – ${day(pick("to"))}` : from ? `from ${day(pick("from"))}` : to ? `up to ${day(pick("to"))}` : "";
  }
  if (!gte && !lt) return null;
  const range = { ...(gte && { gte }), ...(lt && { lt }) };
  return {
    label,
    params,
    where: { OR: [{ paidAt: range }, { paidAt: null, createdAt: range }] },
  };
}

/** Statuses that hold money against a payment — the same set the actions use. */
const REFUND_SHOWN = new Set(["requested", "approved", "processing", "settled"]);

/**
 * Everything the row needs, computed on the server.
 *
 * The refundable ceiling and every figure are worked out here, as Decimals,
 * and reach the client as formatted text. A number crossing into the browser
 * and coming back as an amount is how a float ends up deciding what was
 * written.
 */
type Row = PaymentRow & {
  refundedLabel: string | null;
  remainingLabel: string;
  refundable: boolean;
};

function decorate(rows: PaymentRow[]): Row[] {
  return rows.map((payment) => {
    const held = payment.refunds.filter((refund) => REFUND_SHOWN.has(refund.status));
    const remaining = remainingRefundable(payment.amount, payment.refunds);
    const refunded = add(...held.map((refund) => toMoney(refund.amount)));
    return {
      ...payment,
      refundedLabel: held.length > 0 ? formatMoney(round(refunded), payment.currency) : null,
      remainingLabel: formatMoney(remaining, payment.currency),
      refundable: !remaining.isZero(),
    };
  });
}

function Person({ side, unlinkedNote }: { side: PersonSide; unlinkedNote: string }) {
  const name = (
    <span className="font-semibold text-[var(--ac-ink)]">{side.name}</span>
  );
  return (
    <>
      <p>{side.href ? <Link href={side.href} className="hover:underline">{name}</Link> : name}</p>
      {side.detail && <p className="text-xs text-[var(--ac-ink-2)]">{side.detail}</p>}
      {!side.linked && (
        // Not a blank cell and not a silent fallback: this row cannot answer
        // "what has this student paid?", and the operator has to know that.
        <p className="text-xs text-[var(--ac-ink-3)]">{unlinkedNote}</p>
      )}
    </>
  );
}

/**
 * Columns. NONE of them declares a width, deliberately — a partial width
 * budget crushes the rest to zero and wraps button text one letter per line.
 * Either every column is sized or none is.
 */
function columns(mayRecord: boolean, mayRefund: boolean): Array<LedgerColumn<Row>> {
  return [
    {
      key: "date",
      header: "Date",
      primary: true,
      cell: (p) => <Timestamp value={p.paidAt ?? p.createdAt} />,
    },
    {
      key: "student",
      header: "Paid by",
      cell: (p) => <Person side={studentSide(p)} unlinkedNote="Not linked to an account" />,
    },
    {
      key: "tutor",
      header: "Tutor",
      cell: (p) => {
        const side = tutorSide(p);
        if (!side) return <span className="text-[var(--ac-ink-3)]">—</span>;
        return <Person side={side} unlinkedNote="Name only, no tutor record" />;
      },
    },
    {
      key: "bought",
      header: "What was bought",
      cell: (p) => (
        <>
          {p.note ? <span>{p.note}</span> : <span className="text-xs text-[var(--ac-ink-3)]">Not recorded</span>}
          {p.packages.map((pkg) => (
            <p key={pkg.id} className="text-xs">
              <Link href={`/admin/packages/?focus=${pkg.id}`} className="text-[var(--ac-azure-600)] hover:underline">
                Package: {pkg.subject} · {pkg.sessionsTotal} sessions
              </Link>
            </p>
          ))}
          {p.session && (
            <p className="text-xs">
              <Link href={`/admin/sessions/${p.session.id}`} className="text-[var(--ac-azure-600)] hover:underline">
                Class: {p.session.subject} · <Timestamp value={p.session.scheduledAt} />
              </Link>
            </p>
          )}
        </>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      align: "right",
      cell: (p) => (
        // `whitespace-nowrap`: no width is declared on any column in this
        // table, so the browser is free to narrow this one until "SAR 947.00"
        // breaks after the decimal point and renders as "SAR 947.0" over "0".
        // An amount split across two lines is unreadable as a number, and the
        // three-letter codes are what made it narrow enough to happen.
        <div className="ac-num tabular-nums whitespace-nowrap">
          <p className="font-semibold text-[var(--ac-ink)]">{formatMoney(p.amount, p.currency)}</p>
          {p.refundedLabel && (
            <p className="text-xs text-[var(--ac-danger)]">{p.refundedLabel} refunded</p>
          )}
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      cell: (p) => (
        // `inline-block` + `whitespace-nowrap`: the pill was wrapping inside
        // its own rounded background, so "Pending" rendered as "Pendin" above
        // a stray "g" with the pill drawn around both lines.
        <span
          className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-bold capitalize ${STATUS_STYLE[p.status]}`}
        >
          {p.status}
        </span>
      ),
    },
    {
      key: "gateway",
      header: "Method & gateway reference",
      cell: (p) => (
        <>
          <p className="capitalize">{p.paymentMethod?.replace(/_/g, " ") ?? "—"}</p>
          {p.gatewayPaymentId && <p className="break-all text-xs text-[var(--ac-ink-2)]">{p.gatewayPaymentId}</p>}
          {p.bankReference && <p className="break-all text-xs text-[var(--ac-ink-2)]">Ref {p.bankReference}</p>}
          <p className="break-all text-xs text-[var(--ac-ink-3)]">{p.orderId}</p>
        </>
      ),
    },
    {
      key: "invoice",
      header: "Trail",
      cell: (p) => (
        <div className="flex flex-col gap-1.5">
          <Link href={`/admin/payments/${p.orderId}/`} className="font-semibold text-[var(--ac-azure-600)] hover:underline">
            {p.status === "paid" ? "Invoice & trail" : "Check status"}
          </Link>
          {p.status === "paid" && (
            <Link href={`/admin/payments/${p.orderId}/?copy=owner`} className="text-xs font-semibold text-[var(--ac-warn)] hover:underline">
              Owner copy
            </Link>
          )}
        </div>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      cell: (p) => (
        <PaymentRowActions
          paymentId={p.id}
          orderId={p.orderId}
          status={p.status}
          amountLabel={formatMoney(p.amount, p.currency)}
          remainingLabel={p.remainingLabel}
          refundable={p.refundable}
          mayRecord={mayRecord}
          mayRefund={mayRefund}
        />
      ),
    },
  ];
}

/**
 * Gated, at last.
 *
 * This page enforced nothing beyond "is signed in". `AdminShell` calls
 * `requireAdminSession`, which authenticates and redirects — it reads no
 * capability — and it is a CHILD of the returned JSX, so every query on the
 * page had already run by the time it rendered. An under-privileged staff
 * member who typed the URL got the full page; the rail hiding the link was the
 * only thing standing in the way, and hiding is a courtesy, never the boundary.
 *
 * Money is the sharpest gate in the console: this page lists every order with the customer's name on it.
 *
 * Phase 5 added the three things that make it a ledger rather than a list: the
 * person as a real link where one exists, the gateway reference and event
 * trail, and the two writes — recording money that never touched the gateway,
 * and starting a refund.
 */
export default async function AdminPaymentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const viewer = await requireCapability("money.view");

  const query = await searchParams;
  const { status } = query;
  const requested = typeof status === "string" ? status : undefined;
  // A saved view's (or the filter sheet's) clauses, validated against the payments surface.
  const clauses = validateFilters(parseFilters(query[FILTER_PARAM]), PAYMENT_FIELDS, viewer.capabilities);

  /**
   * Paid is the default, not "everything".
   *
   * This desk answers "what has this business actually collected?", and an
   * unfiltered list buried the 14 real payments among 5 failed and 3 pending
   * ones — rows that moved no money. Reading revenue off it meant visually
   * skipping two thirds of what was on screen, which is how a failed row gets
   * counted as income by eye.
   *
   * Failed and pending are not hidden: both have their own card, each
   * carrying its count, and `?status=all` still shows the lot. The default is
   * a starting point, not a restriction.
   */
  // A view that names a status already answers the question, so the paid-only
  // default would only hide its rows.
  const viewNamesStatus = !requested && clauses.some((clause) => clause.key === "status");
  const filter =
    requested === "all" || viewNamesStatus
      ? null
      : (CARDS.find((card) => card.status === requested)?.status ?? "paid");
  // What "Save current view" stores: the card in use becomes a status clause,
  // so a view saved from Failed (or All) reopens there, not on paid-only.
  const viewClauses: FilterClause[] = clauses.some((clause) => clause.key === "status")
    ? clauses
    : [
        ...clauses,
        filter
          ? { key: "status", op: "is", value: filter }
          : { key: "status", op: "in", value: CARDS.map((card) => card.status) },
      ];

  const period = datePeriod(query);
  // Card and "Show all" links keep the chosen period.
  const periodQs = period ? `&${new URLSearchParams(period.params)}` : "";
  const filterWhere = clauses.length > 0 ? toPrismaWhere(clauses, PAYMENT_FIELDS) : undefined;
  const where =
    filterWhere && period ? { AND: [filterWhere, period.where] } : (filterWhere ?? period?.where);

  const [{ rows: items, error: dbError }, mayRecord, mayRefund, mayExport] = await Promise.all([
    listPayments(500, where),
    can("payments.record"),
    can("leads.refund"),
    can("data.export"),
  ]);

  const monthly = mayExport ? await readMonthlySetting() : null;
  // The send-invoices panel opens on the period already applied above.
  const [, monthY, monthM] = period?.params.month ? MONTH_RE.exec(period.params.month)! : [];
  const sendFrom = monthY ? `${monthY}-${monthM}-01` : (period?.params.from ?? "");
  const sendTo = monthY
    ? `${monthY}-${monthM}-${String(new Date(Date.UTC(Number(monthY), Number(monthM), 0)).getUTCDate()).padStart(2, "0")}`
    : (period?.params.to ?? "");

  const shown = decorate(filter ? items.filter((p) => p.status === filter) : items);
  const totals = totalsByCurrency(items)
    .map(({ currency, total }) => formatMoney(total, currency))
    .join("  |  ");

  /**
   * Only the currencies and tutors already in use.
   *
   * A select holding all 150 ISO codes is a select nobody can use, and every
   * off-platform payment so far has been in a currency this business already
   * takes. Same for tutors: the list is capped, so the form stays usable on a
   * phone rather than loading the whole roster.
   */
  const currencies = [...new Set(["INR", ...items.map((payment) => payment.currency)])].sort();
  const tutors = mayRecord
    ? await prisma.tutor
        .findMany({
          where: { deletedAt: null },
          select: { id: true, displayName: true },
          orderBy: [{ displayName: "asc" }],
          take: 300,
        })
        .catch(() => [])
    : [];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Billing"
        title="Payments"
        description="Every order with its status, method, gateway reference, person and what was bought. Click a card to filter; open a row for its invoice and event trail."
      />
      <form method="get" action="/admin/payments/" className="mb-4 flex flex-wrap items-end gap-3 text-sm text-[var(--ac-ink-2)]">
        {/* Everything else in the URL (status, filters, saved view) rides along. */}
        {Object.entries(query).map(([key, value]) =>
          typeof value === "string" && !(DATE_KEYS as readonly string[]).includes(key) ? (
            <input key={key} type="hidden" name={key} value={value} />
          ) : null,
        )}
        <label className="flex flex-col gap-1">
          Month
          <input type="month" name="month" defaultValue={period?.params.month ?? ""} className={FIELD} style={FIELD_STYLE} />
        </label>
        <span className="pb-2">or</span>
        <label className="flex flex-col gap-1">
          From
          <input type="date" name="from" defaultValue={period?.params.from ?? ""} className={FIELD} style={FIELD_STYLE} />
        </label>
        <label className="flex flex-col gap-1">
          To
          <input type="date" name="to" defaultValue={period?.params.to ?? ""} className={FIELD} style={FIELD_STYLE} />
        </label>
        <button type="submit" className={BUTTON} style={BUTTON_STYLE}>
          Apply dates
        </button>
        {period && (
          <Link
            href={`/admin/payments/?${new URLSearchParams(
              Object.entries(query).filter(
                (entry): entry is [string, string] =>
                  typeof entry[1] === "string" && !(DATE_KEYS as readonly string[]).includes(entry[0]),
              ),
            )}`}
            className="pb-2 font-semibold text-[var(--ac-azure-600)] hover:underline"
          >
            Clear dates
          </Link>
        )}
      </form>

      <div className="mb-5 grid gap-4 md:grid-cols-3">
        {CARDS.map((card) => (
          <Link
            key={card.status}
            // Clicking the active card again shows everything. Explicitly
            // `?status=all`, because the bare path now means "paid".
            href={
              filter === card.status
                ? `/admin/payments/?status=all${periodQs}`
                : `/admin/payments/?status=${card.status}${periodQs}`
            }
            aria-current={filter === card.status ? "true" : undefined}
            className={`block rounded-xl transition hover:opacity-90 ${filter === card.status ? "ring-2 ring-[var(--ac-azure-500)]" : ""}`}
          >
            <AdminMetricCard label={card.label} value={items.filter((p) => p.status === card.status).length} tone={card.tone} />
          </Link>
        ))}
      </div>

      {(mayRecord || mayExport) && !dbError && (
        <div className="mb-5 space-y-3">
          {monthly && (
            <SendInvoicesPanel
              defaultFrom={sendFrom}
              defaultTo={sendTo}
              monthly={{
                enabled: monthly.setting?.enabled ?? false,
                recipients: monthly.setting?.recipients.join(", ") ?? "",
                copy: monthly.setting?.copy ?? "user",
                nextRun: monthly.nextRun,
                lastRun:
                  monthly.setting?.lastRunAt && monthly.setting.lastResult
                    ? `${new Date(monthly.setting.lastRunAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}. ${monthly.setting.lastResult}`
                    : null,
              }}
            />
          )}
          {mayRecord && (
            <RecordPaymentPanel
              methods={[...MANUAL_METHODS]}
              currencies={currencies}
              tutors={tutors.map((tutor) => ({ value: tutor.id, label: tutor.displayName }))}
            />
          )}
        </div>
      )}

      <AdminCard>
        {dbError ? (
          <AdminEmptyState title="Payments could not be read" detail={dbError} />
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-sm text-[var(--ac-ink-2)]">
              <p>
                {filter
                  ? `Showing ${filter} payments only — ${shown.length} of ${items.length}`
                  : `Showing all ${items.length} payments`}
                {period && ` · ${period.label}`}
                {filter && (
                  <Link
                    href={`/admin/payments/?status=all${periodQs}`}
                    className="ml-3 font-semibold text-[var(--ac-ok)] hover:underline"
                  >
                    Show all {items.length}
                  </Link>
                )}
                <Link href="/admin/refunds/" className="ml-3 font-semibold text-[var(--ac-azure-600)] hover:underline">
                  Refunds desk
                </Link>
              </p>
              {totals && (
                <p>
                  Total collected: <span className="font-bold text-[var(--ac-ink)]">{totals}</span>
                </p>
              )}
            </div>

            <Ledger
              caption={`${filter ? `${filter} payments` : "All payments"}, newest first — date, who paid, tutor, what was bought, amount, status, gateway reference and the actions available`}
              columns={columns(mayRecord, mayRefund)}
              rows={shown}
              getRowKey={(p) => p.id}
              toolbar={
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <SurfaceViewTabs
                    surface="payments"
                    surfacePath="/admin/payments"
                    allLabel="All payments"
                    // The bare path means "paid only".
                    allHref="/admin/payments/?status=all"
                    activeViewId={activeViewIdFrom(query)}
                    filters={serialiseFilters(viewClauses)}
                    sort={[]}
                  />
                  <FilterButton fields={PAYMENT_FIELDS} clauses={clauses} basePath="/admin/payments" query={query} />
                </div>
              }
              banner={<FilterChips clauses={clauses} fields={PAYMENT_FIELDS} basePath="/admin/payments" query={query} />}
              empty={
                clauses.length > 0
                  ? { title: "No payment matches this filter", detail: "Clear a filter above to widen the list." }
                  : period
                  ? { title: `No payments in ${period.label}`, detail: "Pick another month or clear the dates." }
                  : {
                      title: filter ? `No ${filter} payments` : "No payments yet",
                      detail: filter
                        ? "Use Show all above to see every payment."
                        : "Take a payment on the /payment page, or record an off-platform one above.",
                    }
              }
            />
          </>
        )}
      </AdminCard>
    </AdminShell>
  );
}
