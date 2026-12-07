import { prisma } from "@/lib/db";
import { formatMoney, toMoney } from "@/lib/money/decimal";
import { INVOICE_KINDS, INVOICE_STATUSES, invoiceTotal } from "@/lib/packages/invoice";

import { AdminShell } from "../_components/AdminShell";
import {
  AdminEmptyState,
  AdminFilterBar,
  AdminPageHeader,
  type AdminFilterOption,
} from "../_components/AdminPrimitives";
import { can, isMissingTableError, requireCapability } from "../_lib/access";
import { MetricRail } from "../_ui/page-shell";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { buildHref, offsetFor, parsePage, parseSort } from "../_ui/ledger-state";
import { Ref, StatusDot, Timestamp, type DotTone, type SpineState } from "../_ui/marks";
import type { Person } from "../packages/MoneyControls";
import { InvoiceRowActions, NewInvoiceForm } from "./InvoiceActions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Invoices | IB Gram Admin" };

const BASE_PATH = "/admin/invoices";

/**
 * Invoices.
 *
 * Numbered, never chosen: `Invoice.number` is unique and the sequence is
 * settled by the database rather than by whatever anybody read a moment
 * earlier — see `src/lib/packages/numbering.ts` for the race that drives it.
 *
 * Nothing on this screen moves money. An invoice is the paperwork that
 * explains a movement; the movement itself was booked when the payment or the
 * package was recorded, and writing a receivable here as well would
 * double-count the same rupees.
 */

const SORTABLE = ["number", "issuedAt", "dueAt", "amount", "status"] as const;

const STATUS_TONE: Record<string, DotTone> = {
  draft: "idle",
  issued: "warn",
  paid: "ok",
  void: "idle",
};

const STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  issued: "Issued",
  paid: "Paid",
  void: "Void",
};

/** `Object.hasOwn`: these values arrive from the database and from the URL. */
function statusTone(value: string): DotTone {
  return Object.hasOwn(STATUS_TONE, value) ? STATUS_TONE[value]! : "idle";
}
function statusLabel(value: string): string {
  return Object.hasOwn(STATUS_LABEL, value) ? STATUS_LABEL[value]! : value;
}

export type InvoiceRow = {
  id: string;
  number: string;
  kind: string;
  status: string;
  amount: unknown;
  tax: unknown;
  currency: string;
  issuedAt: Date;
  dueAt: Date | null;
  student: { id: string; firstName: string | null; lastName: string | null; username: string } | null;
  tutor: { id: string; displayName: string } | null;
};

function personName(
  person: { firstName: string | null; lastName: string | null; username: string } | null,
): string | null {
  if (!person) return null;
  return [person.firstName, person.lastName].filter(Boolean).join(" ").trim() || person.username;
}

/**
 * `now` is a parameter, never read inside a cell. A clock in a component
 * renders one value on the server and another in the browser, which is a
 * hydration mismatch — this console has shipped two of them.
 */
function spineFor(row: InvoiceRow, now: Date): SpineState {
  if (row.status === "void") return "idle";
  if (row.status === "paid") return "done";
  if (row.status === "issued" && row.dueAt && row.dueAt.getTime() < now.getTime()) return "danger";
  if (row.status === "issued") return "active";
  return "attention";
}

/**
 * The columns.
 *
 * Every column declares a width. A partial budget crushes the undeclared ones
 * to zero and wraps button text one letter per line; that shipped once. The
 * three money columns are right-aligned, so the decimal points line up and a
 * figure ten times too large is visible without reading it.
 */
function buildColumns(now: Date, canWrite: boolean): Array<LedgerColumn<InvoiceRow>> {
  const columns: Array<LedgerColumn<InvoiceRow>> = [
    {
      key: "number",
      header: "Number",
      width: "11rem",
      primary: true,
      sortable: true,
      cell: (row) => <Ref value={row.number} />,
    },
    {
      key: "addressee",
      header: "Addressed to",
      width: "13rem",
      cell: (row) => (
        <span style={{ display: "grid", gap: "2px" }}>
          <span style={{ fontWeight: 600 }}>
            {personName(row.student) ?? row.tutor?.displayName ?? "Nobody"}
          </span>
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>{row.kind}</span>
        </span>
      ),
    },
    {
      key: "amount",
      header: "Net",
      width: "8rem",
      align: "right",
      sortable: true,
      cell: (row) => <span className="ac-num tabular-nums">{formatMoney(toMoney(row.amount), row.currency)}</span>,
    },
    {
      key: "tax",
      header: "Tax",
      width: "7rem",
      align: "right",
      hideOnMobile: true,
      cell: (row) => <span className="ac-num tabular-nums">{formatMoney(toMoney(row.tax), row.currency)}</span>,
    },
    {
      key: "total",
      header: "Total",
      width: "8rem",
      align: "right",
      cell: (row) => (
        // Through `invoiceTotal`, which is the only place net and tax are
        // added — so the list, the detail view and the print layout cannot
        // disagree about what is owed.
        <span className="ac-num tabular-nums" style={{ fontWeight: 600 }}>
          {formatMoney(invoiceTotal(toMoney(row.amount), toMoney(row.tax)), row.currency)}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "8rem",
      sortable: true,
      cell: (row) => <StatusDot tone={statusTone(row.status)} label={statusLabel(row.status)} />,
    },
    {
      key: "dueAt",
      header: "Due",
      width: "9rem",
      sortable: true,
      hideOnMobile: true,
      cell: (row) =>
        row.dueAt ? (
          <span style={{ display: "grid", gap: "2px" }}>
            <Timestamp value={row.dueAt} />
            {row.status === "issued" && row.dueAt.getTime() < now.getTime() && (
              <span style={{ fontSize: "var(--ac-text-xs)", fontWeight: 700, color: "var(--ac-danger)" }}>
                overdue
              </span>
            )}
          </span>
        ) : (
          <span style={{ color: "var(--ac-ink-3)" }}>—</span>
        ),
    },
  ];

  if (canWrite) {
    columns.push({
      key: "actions",
      header: "Actions",
      width: "11rem",
      cell: (row) => <InvoiceRowActions invoiceId={row.id} number={row.number} status={row.status} />,
    });
  }

  return columns;
}

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("money.view");

  const query = await searchParams;
  const canWrite = await can("payments.record");
  const now = new Date();

  const page = parsePage(query);
  const sort = parseSort(query, SORTABLE);
  const statusParam = typeof query.status === "string" ? query.status : "";
  const status = (INVOICE_STATUSES as readonly string[]).includes(statusParam) ? statusParam : null;

  let rows: InvoiceRow[] = [];
  let total = 0;
  let drafts = 0;
  let outstanding = 0;
  let overdue = 0;
  let students: Person[] = [];
  let tutors: Person[] = [];
  let packages: Person[] = [];
  let loadError: string | null = null;

  const where = status ? { status } : {};

  try {
    const [found, matching, draftCount, issuedCount, overdueCount] = await Promise.all([
      prisma.invoice.findMany({
        where,
        orderBy: sort.key
          ? [{ [sort.key]: sort.direction }]
          : // Newest first. An invoice list is read to answer "what went out
            // lately" and "what is still unpaid", both of which start at the top.
            [{ issuedAt: "desc" as const }],
        skip: offsetFor(page),
        take: page.pageSize,
        select: {
          id: true,
          number: true,
          kind: true,
          status: true,
          amount: true,
          tax: true,
          currency: true,
          issuedAt: true,
          dueAt: true,
          // Named columns: a `select` on User would carry `passwordHash`.
          student: { select: { id: true, firstName: true, lastName: true, username: true } },
          tutor: { select: { id: true, displayName: true } },
        },
      }),
      prisma.invoice.count({ where }),
      prisma.invoice.count({ where: { status: "draft" } }),
      prisma.invoice.count({ where: { status: "issued" } }),
      prisma.invoice.count({ where: { status: "issued", dueAt: { not: null, lt: now } } }),
    ]);

    rows = found as InvoiceRow[];
    total = matching;
    drafts = draftCount;
    outstanding = issuedCount;
    overdue = overdueCount;

    if (canWrite) {
      const [studentRows, tutorRows, packageRows] = await Promise.all([
        prisma.user.findMany({
          where: { accountType: "student", deletedAt: null },
          orderBy: { createdAt: "desc" },
          take: 200,
          select: { id: true, firstName: true, lastName: true, username: true },
        }),
        prisma.tutor.findMany({
          where: { deletedAt: null },
          orderBy: { displayName: "asc" },
          take: 200,
          select: { id: true, displayName: true },
        }),
        prisma.tuitionPackage.findMany({
          where: { status: "active" },
          orderBy: { createdAt: "desc" },
          take: 200,
          select: {
            id: true,
            subject: true,
            sessionsTotal: true,
            student: { select: { firstName: true, lastName: true, username: true } },
          },
        }),
      ]);
      students = studentRows.map((row) => ({ id: row.id, label: personName(row) ?? row.username }));
      tutors = tutorRows.map((row) => ({ id: row.id, label: row.displayName }));
      packages = packageRows.map((row) => ({
        id: row.id,
        label: `${personName(row.student) ?? "Unknown"} · ${row.subject ?? "no subject"} · ${row.sessionsTotal} sessions`,
      }));
    }
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "The invoice tables are not available on this environment yet. Apply the Phase 5 migration."
      : error instanceof Error
        ? error.message
        : "Could not load the invoices.";
  }

  const filters: AdminFilterOption[] = [
    { label: "All", href: buildHref(BASE_PATH, query, { status: null, page: null }), active: !status },
    ...INVOICE_STATUSES.map((value) => ({
      label: statusLabel(value),
      href: buildHref(BASE_PATH, query, { status: value, page: null }),
      active: status === value,
    })),
  ];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Money"
        title="Invoices"
        description="Numbered demands for money, and the record that money was taken. Open one to print it or save it as a PDF; issuing and voiding both need a typed reason."
      />

      <MetricRail
        metrics={[
          { label: "Drafts", value: drafts, href: `${BASE_PATH}?status=draft` },
          { label: "Issued, unpaid", value: outstanding, href: `${BASE_PATH}?status=issued` },
          { label: "Overdue", value: overdue },
          { label: "Matching this filter", value: total },
        ]}
      />

      {canWrite && (
        <NewInvoiceForm kinds={INVOICE_KINDS} students={students} tutors={tutors} packages={packages} />
      )}

      <AdminFilterBar filters={filters} />

      {loadError ? (
        <AdminEmptyState title="Invoices unavailable" detail={loadError} />
      ) : (
        <Ledger
          caption="Invoices"
          columns={buildColumns(now, canWrite)}
          rows={rows}
          getRowKey={(row) => row.id}
          getRowLabel={(row) => row.number}
          getRowState={(row) => spineFor(row, now)}
          getRowHref={(row) => `${BASE_PATH}/${row.id}`}
          basePath={BASE_PATH}
          query={query}
          sort={sort}
          total={total}
          pageState={page}
          empty={{
            title: status ? `No ${statusLabel(status).toLowerCase()} invoices` : "No invoices yet",
            detail: "Raise one with the button above. The number is allocated for you.",
          }}
        />
      )}
    </AdminShell>
  );
}
