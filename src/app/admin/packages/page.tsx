import { formatMoney, multiply, toMoney } from "@/lib/money/decimal";
import { prisma } from "@/lib/db";
import {
  LOW_BALANCE_SESSIONS,
  PACKAGE_STATUSES,
  expiredPackageWhere,
  isExpired,
  isLowBalance,
  remainingSessions,
} from "@/lib/packages/balance";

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
import { StatusDot, Timestamp, type DotTone, type SpineState } from "../_ui/marks";
import type { Person } from "./MoneyControls";
import { NewPackageForm, PackageRowActions, PackageSweepBar } from "./PackageActions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Packages | IB Gram Admin" };

const BASE_PATH = "/admin/packages";

/**
 * Tuition packages.
 *
 * The one balance on this platform that two people disagree about: a parent
 * counts the sessions they paid for, we count the sessions we delivered. This
 * screen is where those two numbers are made to match — what is left, what is
 * nearly gone, and what has quietly expired with sessions still on it.
 *
 * Every figure is a Decimal until the moment it is printed. `formatMoney` from
 * `src/lib/money/decimal` is the only place an amount becomes a string, which
 * is why nothing here calls `Number()` on a rate.
 */

/** Sort keys a URL may name. An unlisted key is ignored, never passed to `orderBy`. */
const SORTABLE = ["createdAt", "expiresAt", "sessionsUsed", "ratePerSession", "status"] as const;

const STATUS_TONE: Record<string, DotTone> = {
  active: "ok",
  exhausted: "info",
  expired: "warn",
  cancelled: "idle",
  transferred: "idle",
};

const STATUS_LABEL: Record<string, string> = {
  active: "Active",
  exhausted: "Used up",
  expired: "Expired",
  cancelled: "Cancelled",
  transferred: "Transferred",
};

/** `Object.hasOwn`, because these values arrive from the database and the URL. */
function statusTone(value: string): DotTone {
  return Object.hasOwn(STATUS_TONE, value) ? STATUS_TONE[value]! : "idle";
}
function statusLabel(value: string): string {
  return Object.hasOwn(STATUS_LABEL, value) ? STATUS_LABEL[value]! : value;
}

type Row = {
  id: string;
  subject: string | null;
  curriculum: string | null;
  sessionsTotal: number;
  sessionsUsed: number;
  ratePerSession: unknown;
  currency: string;
  status: string;
  expiresAt: Date | null;
  transferredToId: string | null;
  student: { id: string; firstName: string | null; lastName: string | null; username: string } | null;
  tutor: { id: string; displayName: string } | null;
};

function personName(
  person: { firstName: string | null; lastName: string | null; username: string } | null,
): string {
  if (!person) return "Unknown";
  return [person.firstName, person.lastName].filter(Boolean).join(" ").trim() || person.username;
}

/**
 * `now` is a parameter, never read inside a cell.
 *
 * A clock inside a component renders one value on the server and another in the
 * browser, which is a hydration mismatch — this console has shipped two of
 * them. The page reads the clock once and every expiry decision below uses
 * that one instant, which also means a row cannot be "expiring" in one column
 * and "live" in the next.
 */
function spineFor(row: Row, now: Date): SpineState {
  if (row.status === "transferred" || row.status === "cancelled") return "idle";
  if (row.status === "expired" || isExpired(row, now)) return "danger";
  if (row.status === "exhausted") return "done";
  if (isLowBalance(row)) return "attention";
  return "active";
}

/**
 * The columns.
 *
 * EVERY column declares a width. A partial budget crushes the undeclared ones
 * to zero and wraps button text one letter per line; that shipped once and is
 * the reason this comment exists. Money columns are right-aligned so the
 * decimal points line up and a figure that is ten times too large is visible
 * at a glance.
 */
function buildColumns(
  now: Date,
  canWrite: boolean,
  showRates: boolean,
  students: Person[],
  tutors: Person[],
): Array<LedgerColumn<Row>> {
  const columns: Array<LedgerColumn<Row>> = [
    {
      key: "student",
      header: "Student",
      width: "13rem",
      primary: true,
      cell: (row) => (
        <span style={{ display: "grid", gap: "2px" }}>
          <span style={{ fontWeight: 600 }}>{personName(row.student)}</span>
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            {row.tutor ? row.tutor.displayName : "No tutor set"}
          </span>
        </span>
      ),
    },
    {
      key: "subject",
      header: "Subject",
      width: "9rem",
      hideOnMobile: true,
      cell: (row) => [row.curriculum, row.subject].filter(Boolean).join(" · ") || "—",
    },
    {
      key: "sessionsUsed",
      header: "Sessions",
      width: "9rem",
      sortable: true,
      cell: (row) => {
        const left = remainingSessions(row);
        return (
          <span style={{ display: "grid", gap: "2px" }}>
            <span className="ac-num tabular-nums">
              {row.sessionsUsed} / {row.sessionsTotal}
            </span>
            <span
              style={{
                fontSize: "var(--ac-text-xs)",
                fontWeight: isLowBalance(row) ? 700 : 400,
                color: isLowBalance(row) ? "var(--ac-warn)" : "var(--ac-ink-3)",
              }}
            >
              {left === 0 ? "none left" : `${left} left`}
              {isLowBalance(row) ? " · low" : ""}
            </span>
          </span>
        );
      },
    },
    {
      key: "ratePerSession",
      header: "Rate",
      width: "8rem",
      align: "right",
      sortable: true,
      cell: (row) => (
        <span className="ac-num tabular-nums">{formatMoney(toMoney(row.ratePerSession), row.currency)}</span>
      ),
    },
    {
      key: "unearned",
      header: "Not yet taught",
      width: "9rem",
      align: "right",
      cell: (row) => (
        // Rate x sessions left, as a Decimal throughout: this is the slice of
        // deferred revenue this package still owes in teaching, and it is the
        // figure a finance screen reconciles against the ledger.
        <span className="ac-num tabular-nums">
          {formatMoney(multiply(toMoney(row.ratePerSession), remainingSessions(row)), row.currency)}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "8rem",
      sortable: true,
      cell: (row) => (
        <span style={{ display: "grid", gap: "2px" }}>
          <StatusDot tone={statusTone(row.status)} label={statusLabel(row.status)} />
          {row.transferredToId && (
            // The chain, stated. A transferred package is kept rather than
            // edited in place, and without this the row reads as a dead end.
            <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              moved to a newer package
            </span>
          )}
        </span>
      ),
    },
    {
      key: "expiresAt",
      header: "Expires",
      width: "9rem",
      sortable: true,
      hideOnMobile: true,
      cell: (row) =>
        row.expiresAt ? (
          <span style={{ display: "grid", gap: "2px" }}>
            <Timestamp value={row.expiresAt} />
            {isExpired(row, now) && row.status === "active" && (
              <span style={{ fontSize: "var(--ac-text-xs)", fontWeight: 700, color: "var(--ac-danger)" }}>
                past its date
              </span>
            )}
          </span>
        ) : (
          <span style={{ color: "var(--ac-ink-3)" }}>no expiry</span>
        ),
    },
  ];

  if (canWrite) {
    columns.push({
      key: "actions",
      header: "Actions",
      width: "16rem",
      cell: (row) => (
        <PackageRowActions
          packageId={row.id}
          label={personName(row.student)}
          remaining={remainingSessions(row)}
          canDraw={row.status === "active" && remainingSessions(row) > 0 && !isExpired(row, now)}
          students={students}
          tutors={tutors}
        />
      ),
    });
  }

  // The package price is a rate: a money.rates block hides it from a
  // money.view holder too, and so the figure worked out from it.
  return showRates ? columns : columns.filter((column) => column.key !== "ratePerSession" && column.key !== "unearned");
}

export default async function PackagesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("money.view");

  const query = await searchParams;
  const canWrite = await can("payments.record");
  const showRates = await can("money.rates");
  const now = new Date();

  const page = parsePage(query);
  // Without rates, `?sort=ratePerSession` would still rank the hidden prices.
  const sort = parseSort(query, showRates ? SORTABLE : SORTABLE.filter((key) => key !== "ratePerSession"));
  const statusParam = typeof query.status === "string" ? query.status : "";
  const status = (PACKAGE_STATUSES as readonly string[]).includes(statusParam) ? statusParam : null;
  const onlyLow = query.low === "1";
  /**
   * `?focus=` is the convention the low-balance notification already links to
   * (and `/admin/demand` already honours). Without it the alert "Priya Shah has
   * 2 sessions left" lands on the whole active book and the operator has to
   * find the row by eye. Scoped like every other read here — `money.view` sees
   * the money, so a package id in the URL chooses a row, not an audience.
   */
  const focusId = typeof query.focus === "string" ? query.focus.trim() : "";

  let rows: Row[] = [];
  let total = 0;
  let active = 0;
  let overdue = 0;
  let lowIds: string[] = [];
  let students: Person[] = [];
  let tutors: Person[] = [];
  let loadError: string | null = null;

  try {
    /**
     * The low-balance set is computed in JavaScript from a narrow read.
     *
     * Prisma cannot compare two columns in a `where`, so "sessionsUsed is
     * within two of sessionsTotal" is not expressible as a filter — and the
     * alternatives are raw SQL or a second, divergent copy of the predicate.
     * `isLowBalance` stays the single tested definition instead.
     *
     * ponytail: one scan of the active book, capped. Move to a generated
     * `sessionsRemaining` column, or a raw count, if the active book ever
     * outgrows this cap.
     */
    const [liveBalances, overdueCount, activeCount] = await Promise.all([
      prisma.tuitionPackage.findMany({
        where: { status: "active" },
        take: 2000,
        select: { id: true, sessionsTotal: true, sessionsUsed: true },
      }),
      prisma.tuitionPackage.count({ where: expiredPackageWhere(now) }),
      prisma.tuitionPackage.count({ where: { status: "active" } }),
    ]);

    lowIds = liveBalances.filter((row) => isLowBalance(row)).map((row) => row.id);
    overdue = overdueCount;
    active = activeCount;

    const where = {
      ...(status ? { status } : {}),
      ...(onlyLow ? { id: { in: lowIds } } : {}),
      // Last, so the most specific selection wins the `id` key.
      ...(focusId ? { id: focusId } : {}),
    };

    const orderBy = sort.key
      ? [{ [sort.key]: sort.direction }]
      : // Default: the packages somebody has to do something about first —
        // active ones, soonest to expire. Postgres puts NULLs last on an
        // ascending sort, so open-ended packages fall below the ones with a
        // deadline without a `nulls` clause.
        [{ status: "asc" as const }, { expiresAt: "asc" as const }];

    const [found, matching] = await Promise.all([
      prisma.tuitionPackage.findMany({
        where,
        orderBy,
        skip: offsetFor(page),
        take: page.pageSize,
        select: {
          id: true,
          subject: true,
          curriculum: true,
          sessionsTotal: true,
          sessionsUsed: true,
          ratePerSession: showRates,
          currency: true,
          status: true,
          expiresAt: true,
          transferredToId: true,
          // Named columns: a `select` on User would carry `passwordHash`.
          student: { select: { id: true, firstName: true, lastName: true, username: true } },
          tutor: { select: { id: true, displayName: true } },
        },
      }),
      prisma.tuitionPackage.count({ where }),
    ]);

    rows = found as Row[];
    total = matching;

    if (canWrite) {
      // Only read for the write controls: a viewer never sees the pickers, so
      // there is nothing to populate.
      const [studentRows, tutorRows] = await Promise.all([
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
      ]);
      students = studentRows.map((row) => ({ id: row.id, label: personName(row) }));
      tutors = tutorRows.map((row) => ({ id: row.id, label: row.displayName }));
    }
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "The package tables are not available on this environment yet. Apply the Phase 5 migration."
      : error instanceof Error
        ? error.message
        : "Could not load the packages.";
  }

  /**
   * Every filter clears `focus`, so arriving from a notification on a one-row
   * list is not a trap — "All" is the way back to the book.
   */
  const filters: AdminFilterOption[] = [
    {
      label: "All",
      href: buildHref(BASE_PATH, query, { status: null, low: null, focus: null, page: null }),
      active: !status && !onlyLow && !focusId,
    },
    ...PACKAGE_STATUSES.map((value) => ({
      label: statusLabel(value),
      href: buildHref(BASE_PATH, query, { status: value, low: null, focus: null, page: null }),
      active: status === value,
    })),
    {
      label: `Low balance (≤${LOW_BALANCE_SESSIONS})`,
      href: buildHref(BASE_PATH, query, { low: "1", status: null, focus: null, page: null }),
      active: onlyLow,
      count: lowIds.length,
    },
  ];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Money"
        title="Tuition packages"
        description="Sessions bought up front, and how many are left. A package is money taken for teaching that has not happened yet, so it is held as deferred revenue and converted one session at a time."
      />

      <MetricRail
        metrics={[
          { label: "Active", value: active, href: `${BASE_PATH}?status=active` },
          { label: `Low balance (≤${LOW_BALANCE_SESSIONS})`, value: lowIds.length, href: `${BASE_PATH}?low=1` },
          { label: "Past expiry, still active", value: overdue },
          { label: "Matching this filter", value: total },
        ]}
      />

      {/* Selling a package means setting its rate. */}
      {canWrite && showRates && <NewPackageForm students={students} tutors={tutors} />}

      <AdminFilterBar filters={filters} />

      {loadError ? (
        <AdminEmptyState title="Packages unavailable" detail={loadError} />
      ) : (
        <Ledger
          caption="Tuition packages"
          columns={buildColumns(now, canWrite, showRates, students, tutors)}
          rows={rows}
          getRowKey={(row) => row.id}
          getRowLabel={(row) => personName(row.student)}
          // The spine is the balance: amber at two sessions left, red once the
          // expiry date has passed. The whole point of a low-balance alert is
          // that it is visible without reading a number.
          getRowState={(row) => spineFor(row, now)}
          basePath={BASE_PATH}
          query={query}
          sort={sort}
          total={total}
          pageState={page}
          banner={canWrite ? <PackageSweepBar overdue={overdue} /> : null}
          empty={{
            title: onlyLow ? "No package is running low" : "No packages yet",
            detail: onlyLow
              ? `Nothing is down to ${LOW_BALANCE_SESSIONS} sessions or fewer.`
              : "Sell one with the button above, or record the payment first and link it.",
          }}
        />
      )}
    </AdminShell>
  );
}
