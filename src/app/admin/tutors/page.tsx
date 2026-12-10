import type { Prisma } from "@prisma/client";
import Link from "next/link";

import { tableReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";

import { AdminShell } from "../_components/AdminShell";
import { AdminButtonLink, AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { can, canSeeContactDetails, requireCapability } from "../_lib/access";
import { exportNeedsApproval } from "../_lib/audit";
import { loadInspectorRecord } from "../_lib/inspector";
import { listMacros } from "../_lib/macros";
import { maskEmail, maskPhone } from "../_lib/masking";
import { querySurface } from "../_lib/surface-query";
import { getSurface, heldSortKeys } from "../_lib/surfaces";
import { scopeWhere, withScope } from "../_lib/scope";
import { ExportButton } from "../_ui/ExportButton";
import { FilterButton } from "../_ui/FilterSheet";
import { FilterChips } from "../_ui/FilterChips";
import { Inspector } from "../_ui/Inspector";
import { MacroMenu } from "../_ui/MacroMenu";
import { RevealField } from "../_ui/RevealField";
import { MetricRail } from "../_ui/page-shell";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { LedgerSelectionProvider } from "../_ui/LedgerSelection";
import { FILTER_PARAM, heldFields, parseFilters, serialiseFilters, toPrismaWhere, validateFilters } from "../_ui/ledger-filters";
import {
  NEWEST_FIRST,
  buildHref,
  finishPage,
  parseMultiSort,
  parsePage,
  planPage,
  serialiseMultiSort,
  toPrismaOrderBy,
} from "../_ui/ledger-state";
import { BandStrip, Money, StatusDot, Timestamp, type DotTone, type SpineState } from "../_ui/marks";
import { TutorsBulkBar } from "./TutorsBulkBar";
import { TutorsViewTabs } from "./TutorsViewTabs";

export const dynamic = "force-dynamic";
export const metadata = { title: "Tutors | IB Gram Admin" };

const SURFACE = "tutors";
const BASE_PATH = "/admin/tutors";

type TutorRow = {
  id: string;
  displayName: string;
  email: string | null;
  phone: string | null;
  status: string;
  verified: boolean;
  rating: number | null;
  reviewCount: number;
  experienceYears: number | null;
  createdAt: Date;
  /** Null when this tutor has no login and so cannot use the tutor dashboard. */
  userId: string | null;
  /**
   * The exact decimal as a string. `Decimal` -> string once, here, never
   * `Number()`: this is the number every price on the public site is derived
   * from, and a tutor without one cannot be booked. Absent, with `currency`,
   * for a viewer without `money.rates`: neither is selected for them.
   */
  hourlyRate?: string | null;
  currency?: string;
  /** The quality band, 1–7; null when never scored or TutorQuality is not migrated. */
  band: number | null;
};

/**
 * The columns this table loads. Narrower than `querySurface`'s own select
 * because this page re-runs the row query itself — see SOFT_DELETE below — and
 * a list has no business pulling a tutor's bio or FAQ blob.
 */
const TUTOR_SELECT = {
  id: true,
  displayName: true,
  email: true,
  phone: true,
  status: true,
  verified: true,
  rating: true,
  reviewCount: true,
  experienceYears: true,
  createdAt: true,
  userId: true,
} as const;

/**
 * The list's own always-on scope.
 *
 * A tutor is soft-deleted: `/admin/api/tutors/[id]` DELETE sets `deletedAt`
 * and `status: archived` rather than removing the row, so the table and every
 * action over it must exclude those rows. `bulk-actions.ts` already ANDs
 * `{ deletedAt: null }` into `tutor.status` runs and `export.ts` into the
 * tutors export, but `querySurface` compiles only the URL filter and has no
 * per-surface base `where` — so used as-is the table would list soft-deleted
 * tutors that "select all matching" and every export deliberately refuse to
 * touch. An operator would see the row, tick it, and watch the action skip it.
 *
 * Known cost: one extra findMany + count per render, because `querySurface` is
 * still the thing that validates the filter, parses the sort and clamps the
 * page, and re-deriving those here is exactly the drift that module exists to
 * prevent. Removing the duplicate pair is a `scopeWhere` on `QUERYABLE.tutors`
 * in `_lib/surface-query.ts` — one line, in a file this surface does not own.
 */
const SOFT_DELETE = { deletedAt: null } as const;

const STATUS_TONE: Record<string, DotTone> = {
  draft: "warn",
  active: "ok",
  paused: "info",
  archived: "idle",
};

type Query = Record<string, string | string[] | undefined>;

/**
 * The URL, narrowed to what this viewer may filter and sort by.
 *
 * `querySurface` checks a clause against the surface, not the person, and the
 * rate is on the tutors surface — so `?f=hourlyRate:gt:500` or `?sort=hourlyRate`
 * would answer "who charges more than 500" for somebody shown no Rate column.
 * Narrowed before anything reads the query, so neither reaches a database call
 * or a link built from it.
 */
function heldQuery(query: Query, held: ReadonlySet<string>): Query {
  const surface = getSurface(SURFACE);
  if (!surface) return query;
  const filters = validateFilters(parseFilters(query[FILTER_PARAM]), surface.filterFields, held);
  const sort = parseMultiSort(query, heldSortKeys(surface, held));
  return {
    ...query,
    [FILTER_PARAM]: serialiseFilters(filters) ?? undefined,
    sort: serialiseMultiSort(sort) ?? undefined,
  };
}

/**
 * Columns, built for who is looking.
 *
 * An owner or lead reads contact details directly — see `canSeeContactDetails`.
 * Everyone else gets the masked value plus a reveal control, which is where the
 * written reason, the daily cap and /admin/logs/reveals do their work. Building
 * the columns per viewer rather than masking in CSS matters: the masked string
 * is all that ever reaches the browser, so the real value is not sitting in the
 * page source for anyone who opens dev tools.
 *
 * Only the keys `surfaces.ts` lists in `sortableKeys` are marked sortable — a
 * header link for anything else would build a `?sort=` the query layer drops,
 * so the arrow would move and the order would not.
 *
 * The rate is finance (`money.rates`): without it there is no Rate column at
 * all, rather than an empty or masked one.
 */
function buildColumns(showContact: boolean, showRates: boolean): Array<LedgerColumn<TutorRow>> {
  const contact = (
    row: TutorRow,
    field: "email" | "phone",
    masked: string,
    label: string,
  ) => {
    const value = row[field];
    if (!value) return "—";
    if (showContact) return value;
    return (
      <RevealField
        masked={masked}
        subjectType="tutor"
        subjectId={row.id}
        field={field}
        label={label}
      />
    );
  };

  return [
    // Key is `displayName`, not `name`: the column key is also the `?sort=`
    // token, and the surface publishes the Prisma column name.
    {
      key: "displayName",
      header: "Name",
      primary: true,
      sortable: true,
      cell: (row) => row.displayName,
    },
    {
      key: "email",
      header: "Email",
      cell: (row) => contact(row, "email", maskEmail(row.email), `${row.displayName}'s email`),
    },
    {
      key: "phone",
      header: "Phone",
      hideOnMobile: true,
      cell: (row) =>
        contact(row, "phone", maskPhone(row.phone), `${row.displayName}'s phone number`),
    },
    {
      key: "status",
      header: "Status",
      sortable: true,
      cell: (row) => <StatusDot tone={STATUS_TONE[row.status] ?? "idle"} label={row.status} />,
    },
    /**
     * The two facts that decide whether a tutor can actually be used, neither
     * of which this table showed.
     *
     * No login = they cannot open the tutor dashboard, so every teacher
     * feature is dead for them. No rate = nothing can be quoted, so they
     * cannot be booked. Both read as a word, never as a colour alone.
     */
    {
      key: "userId",
      header: "Login",
      cell: (row) => (
        <StatusDot tone={row.userId ? "ok" : "warn"} label={row.userId ? "Can sign in" : "No login"} />
      ),
    },
    ...(showRates
      ? [
          {
            key: "hourlyRate",
            header: "Rate",
            align: "right",
            cell: (row) =>
              row.hourlyRate == null ? (
                <StatusDot tone="warn" label="Not bookable" />
              ) : (
                <Money amount={row.hourlyRate} currency={row.currency ?? "INR"} />
              ),
          } satisfies LedgerColumn<TutorRow>,
        ]
      : []),
    {
      key: "verified",
      header: "Verified",
      cell: (row) => (
        <StatusDot tone={row.verified ? "ok" : "warn"} label={row.verified ? "Verified" : "Pending"} />
      ),
    },
    {
      key: "band",
      header: "Quality",
      cell: (row) => (row.band == null ? "—" : <BandStrip band={row.band} label={`${row.displayName}'s quality`} />),
    },
    {
      key: "rating",
      header: "Rating",
      sortable: true,
      align: "right",
      cell: (row) => (row.rating == null ? "—" : row.rating.toFixed(1)),
    },
    {
      key: "reviewCount",
      header: "Reviews",
      sortable: true,
      align: "right",
      hideOnMobile: true,
      cell: (row) => row.reviewCount,
    },
    {
      key: "experienceYears",
      header: "Years",
      sortable: true,
      align: "right",
      hideOnMobile: true,
      cell: (row) => (row.experienceYears == null ? "—" : row.experienceYears),
    },
    {
      key: "createdAt",
      header: "Joined",
      sortable: true,
      cell: (row) => <Timestamp value={row.createdAt} />,
    },
  ];
}

/**
 * The 3px left spine.
 *
 * Unverified is the queue this table exists to drain, so those rows are flagged
 * whatever their publish status — except once archived, where nobody is waiting
 * on the verification any more.
 */
function rowState(row: TutorRow): SpineState {
  if (row.status === "archived") return "idle";
  if (!row.verified) return "attention";
  return row.status === "active" ? "active" : "idle";
}

/** Links out of the inspector, so the editor the old table linked to stays reachable. */
function InspectorLink({ href, children }: { href: string; children: string }) {
  return (
    <Link
      href={href}
      className="inline-flex items-center rounded-[var(--ac-radius-sm)] border px-3 py-1.5 font-semibold"
      style={{
        borderColor: "var(--ac-line-strong)",
        background: "var(--ac-surface)",
        color: "var(--ac-ink-2)",
        fontSize: "var(--ac-text-xs)",
      }}
    >
      {children}
    </Link>
  );
}

export default async function AdminTutorsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const viewer = await requireCapability("people.view");
  const showRates = viewer.capabilities.has("money.rates");
  const query = heldQuery(await searchParams, viewer.capabilities);
  // The sheet and the chips offer only these, so a money field this viewer
  // does not hold is not even named in the page.
  const fields = heldFields(getSurface(SURFACE)?.filterFields ?? [], viewer.capabilities);
  // The viewer's territory: null for owners and global staff.
  const scope = scopeWhere(viewer, "tutors");

  let result: Awaited<ReturnType<typeof querySurface<TutorRow>>> = null;
  let rows: TutorRow[] = [];
  let total = 0;
  let counts: Array<{ status: string; verified: boolean; _count: number }> = [];
  let noLogin = 0;
  let noRate = 0;
  let loadError: string | null = null;

  try {
    result = await querySurface<TutorRow>(SURFACE, query, viewer);

    if (result) {
      // `toPrismaWhere` compiles only fields the surface published and always
      // returns an object keyed by `AND`, so adding `deletedAt` cannot collide
      // with a clause the URL asked for.
      const where = withScope(
        { ...toPrismaWhere(result.filters, fields), ...SOFT_DELETE },
        scope,
      ) as Prisma.TutorWhereInput;
      // `parseMultiSort` has already dropped any key the surface did not
      // publish in `sortableKeys`, so every key left here is a real column.
      const orderBy =
        result.sort.length > 0
          ? (toPrismaOrderBy(result.sort) as Prisma.TutorOrderByWithRelationInput[])
          : [{ createdAt: "desc" as const }];

      // The same page plan querySurface used, so the pager's cursors are this query's rows.
      const plan = planPage(query, parsePage(query), result.sort.length > 0 ? null : NEWEST_FIRST);
      const [scopedRows, scopedTotal] = await Promise.all([
        prisma.tutor.findMany({
          where: plan.where ? { AND: [where, plan.where] } : where,
          orderBy: plan.orderBy ?? orderBy,
          // The rate is never read for a viewer without `money.rates`, so it
          // cannot reach their page by any later slip.
          select: { ...TUTOR_SELECT, hourlyRate: showRates, currency: showRates },
          skip: plan.skip,
          take: plan.take,
        }),
        prisma.tutor.count({ where }),
      ]);
      const shown = finishPage(plan, scopedRows, scopedTotal, (row) => row.createdAt);
      result.page = shown.page;
      // Bands in their own query, only once the table exists: selected through
      // the relation, an unmigrated TutorQuality would fail the whole list.
      const bands =
        shown.rows.length > 0 && (await tableReady("TutorQuality"))
          ? await prisma.tutorQuality.findMany({
              where: { tutorId: { in: shown.rows.map((row) => row.id) } },
              select: { tutorId: true, band: true },
            })
          : [];
      const bandOf = new Map(bands.map((entry) => [entry.tutorId, entry.band]));
      // `Decimal` -> string at the loader, once. The rest of the page only
      // ever formats it.
      rows = shown.rows.map(({ hourlyRate, currency, ...row }) => ({
        ...row,
        ...(showRates
          ? { hourlyRate: hourlyRate == null ? null : hourlyRate.toString(), currency: currency || "INR" }
          : {}),
        band: bandOf.get(row.id) ?? null,
      }));
      total = scopedTotal;
    }

    // Grouped by status AND verified in one pass: the rail needs both splits,
    // and two groupBy calls would be two round trips for facts one already has.
    const grouped = await prisma.tutor.groupBy({
      by: ["status", "verified"],
      where: withScope(SOFT_DELETE, scope),
      _count: { _all: true },
    });
    counts = grouped.map((entry) => ({
      status: entry.status,
      verified: entry.verified,
      _count: entry._count._all,
    }));

    // The two queues nothing counted: tutors who cannot sign in, and tutors
    // who cannot be sold. Both are work, so both belong on the rail — the
    // second only for finance, since "has no rate" is a fact about the rate.
    [noLogin, noRate] = await Promise.all([
      prisma.tutor.count({ where: withScope({ ...SOFT_DELETE, userId: null }, scope) }),
      showRates ? prisma.tutor.count({ where: withScope({ ...SOFT_DELETE, hourlyRate: null }, scope) }) : 0,
    ]);
  } catch (error) {
    loadError = error instanceof Error ? error.message : "Could not load tutors.";
  }

  if (!result && !loadError) loadError = "The tutors surface is not configured.";

  const sum = (match: (entry: (typeof counts)[number]) => boolean) =>
    counts.reduce((running, entry) => (match(entry) ? running + entry._count : running), 0);
  const byStatus = (status: string) => sum((entry) => entry.status === status);
  const allCount = sum(() => true);

  // `?inspect=<id>` is what opens the panel, so the open record is part of the
  // page's URL state like everything else — a pasted link reopens it.
  const inspectId = typeof query.inspect === "string" ? query.inspect : null;

  const [mayEdit, showContact, macros, inspected] = await Promise.all([
    can("tutors.edit"),
    canSeeContactDetails(),
    listMacros(SURFACE).catch(() => []),
    inspectId
      ? loadInspectorRecord({ surface: SURFACE, id: inspectId }).catch(() => null)
      : Promise.resolve(null),
  ]);
  const columns = buildColumns(showContact, showRates);

  // The export gate is evaluated on the server: the threshold and the PII rule
  // live in a server-only module, and a client deciding whether it needs
  // approval would be a client deciding whether to ask permission.
  const containsPii = true; // every tutor row carries a name, and most an email and phone
  const needsApproval = exportNeedsApproval(total, containsPii);
  const filtered = (result?.filters.length ?? 0) > 0;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Tutors"
        title="Tutor Management"
        description="Every tutor profile: subjects, verification, status and ratings. Filter, work them as a queue, and act on many at once — every bulk change is reversible for 7 days."
        actions={mayEdit ? <AdminButtonLink href="/admin/tutors/new">New tutor</AdminButtonLink> : undefined}
      />

      <MetricRail
        metrics={[
          { label: "All tutors", value: allCount, href: BASE_PATH },
          { label: "Live", value: byStatus("active"), href: `${BASE_PATH}?f=status:is:active` },
          { label: "Draft", value: byStatus("draft"), href: `${BASE_PATH}?f=status:is:draft` },
          { label: "Paused", value: byStatus("paused"), href: `${BASE_PATH}?f=status:is:paused` },
          { label: "Archived", value: byStatus("archived"), href: `${BASE_PATH}?f=status:is:archived` },
          {
            label: "Unverified",
            value: sum((entry) => !entry.verified),
            href: `${BASE_PATH}?f=verified:is:false`,
          },
          /**
           * The two queues nothing counted, now that both facts matter.
           *
           * **No login** — a tutor profile is not an account. Without one they
           * cannot open the tutor dashboard, see their students, mark a lesson
           * taught or read a message. They exist on the website and nowhere
           * else, and nobody finds out until the family asks why their tutor
           * never replies.
           *
           * **No rate** — every price on the public site is derived from
           * `Tutor.hourlyRate` through `src/lib/booking/plans.ts`. A tutor
           * without one cannot be booked at all: the profile shows the free
           * demo and an honest line instead of a price, which is correct and
           * is also invisible from here.
           *
           * Both are work, so both are on the rail with a filter behind them
           * rather than being a number somebody has to go looking for.
           */
          { label: "No login", value: noLogin, href: `${BASE_PATH}?f=userId:empty` },
          ...(showRates
            ? [{ label: "No rate — cannot be booked", value: noRate, href: `${BASE_PATH}?f=hourlyRate:empty` }]
            : []),
          { label: "Matching filter", value: total },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Database not reachable" detail={loadError} />
      ) : (
        <LedgerSelectionProvider pageIds={rows.map((row) => row.id)} totalMatching={total}>
          <Ledger
            caption="Tutors"
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.id}
            getRowLabel={(row) => row.displayName}
            getRowHref={(row) => buildHref(BASE_PATH, query, { inspect: row.id })}
            getRowState={rowState}
            selectable={mayEdit}
            multiSort={result?.sort ?? []}
            basePath={BASE_PATH}
            query={query}
            total={total}
            pageState={result?.page}
            toolbar={
              <div className="flex flex-wrap items-center justify-between gap-2">
                <TutorsViewTabs
                  activeViewId={typeof query.view === "string" ? query.view : null}
                  surfacePath={BASE_PATH}
                  filters={result?.filterParam ?? null}
                  sort={result?.sort ?? []}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <FilterButton
                    fields={fields}
                    clauses={result?.filters ?? []}
                    basePath={BASE_PATH}
                    query={query}
                  />
                  {mayEdit && <MacroMenu surface={SURFACE} entityType="Tutor" macros={macros} />}
                  <ExportButton
                    surface={SURFACE}
                    noun="tutors"
                    filters={result?.filterParam ?? null}
                    rowCount={total}
                    containsPii={containsPii}
                    needsApproval={needsApproval}
                  />
                </div>
              </div>
            }
            banner={
              <>
                <FilterChips
                  clauses={result?.filters ?? []}
                  fields={fields}
                  basePath={BASE_PATH}
                  query={query}
                />
                {mayEdit && (
                  <TutorsBulkBar filters={result?.filterParam ?? null} totalMatching={total} macros={macros} />
                )}
              </>
            }
            empty={{
              title: filtered ? "No tutors match this filter" : "No tutors yet",
              detail: filtered
                ? "Clear a filter above, or widen the range."
                : "Add one with New tutor, or publish a profile from Tutor signups.",
            }}
          />
        </LedgerSelectionProvider>
      )}

      {inspectId && (
        <Inspector
          record={inspected}
          basePath={BASE_PATH}
          query={query}
          actions={
            inspected ? (
              <>
                <InspectorLink href={`${BASE_PATH}/${inspected.id}`}>Open full profile</InspectorLink>
                {mayEdit && (
                  <InspectorLink href={`${BASE_PATH}/${inspected.id}/edit`}>
                    Edit tutor, subjects & reviews
                  </InspectorLink>
                )}
              </>
            ) : undefined
          }
        />
      )}
    </AdminShell>
  );
}
