import { prisma } from "@/lib/db";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { can, canSeeContactDetails, isMissingTableError, requireCapability } from "../_lib/access";
import { bulkActionsForSurface } from "../_lib/bulk-actions";
import { maskEmail, maskPhone } from "../_lib/masking";
import { parseColumns } from "../_lib/saved-views";
import { scopeWhere, withScope } from "../_lib/scope";
import { getSurface, heldSortKeys } from "../_lib/surfaces";
import { loadInspectorRecord } from "../_lib/inspector";
import { Inspector, InspectorLink } from "../_ui/Inspector";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { ColumnPickerButton } from "../_ui/ColumnPicker";
import { FilterButton } from "../_ui/FilterSheet";
import { FilterChips } from "../_ui/FilterChips";
import { GroupMenu } from "../_ui/GroupMenu";
import { LedgerSelectionProvider } from "../_ui/LedgerSelection";
import { MetricRail } from "../_ui/page-shell";
import { RevealField } from "../_ui/RevealField";
import {
  FILTER_PARAM,
  describeFilters,
  parseFilters,
  serialiseFilters,
  toPrismaWhere,
  validateFilters,
} from "../_ui/ledger-filters";
import {
  NEWEST_FIRST,
  applyColumnPreference,
  buildHref,
  finishPage,
  groupedOrderBy,
  parseGroup,
  parseMultiSort,
  parsePage,
  planPage,
} from "../_ui/ledger-state";
import { StatusDot, Timestamp } from "../_ui/marks";
import { StudentsBulkBar } from "./StudentsBulkBar";
import { StudentsViewTabs } from "./StudentsViewTabs";

export const dynamic = "force-dynamic";
export const metadata = { title: "Students | IB Gram Admin" };

const SURFACE = "students";
const BASE_PATH = "/admin/students";

/**
 * The students ledger.
 *
 * Built on StudentProfile rather than User: a student is somebody who told us
 * what they are studying, and the bare User rows include tutors, parents and
 * staff. The profile's `userId` is what the 360° record keys off, since almost
 * every related table — demos, threads, payments — hangs off the login account.
 *
 * The filter, sort and group vocabulary comes from `_lib/surfaces.ts`, not from
 * this file. One registry, so a saved view, an export and a bulk run can never
 * be compiled against a different allow-list than the table the operator was
 * looking at — the drift that had already shipped once, when a second copy of
 * the lead fields was missing `phone` and "select all matching" silently
 * resolved a wider set than the screen showed.
 */
const surface = getSurface(SURFACE);
// Module scope, so a missing registry entry fails the build rather than every
// request: this page cannot render without the allow-list.
if (!surface) throw new Error('The "students" surface is missing from _lib/surfaces.ts.');

const STUDENTS = surface;
const FILTER_FIELDS = surface.filterFields;
const GROUPABLE_KEYS = surface.groupableKeys;

type StudentRow = {
  id: string;
  userId: string;
  phone: string;
  parentName: string | null;
  curriculum: string;
  grade: string;
  school: string | null;
  subjects: string[];
  city: string;
  learningModes: string[];
  status: string;
  createdAt: Date;
  user: {
    id: string;
    email: string;
    username: string;
    firstName: string | null;
    lastName: string | null;
    deletedAt: Date | null;
  } | null;
};

const GROUP_LABELS: Record<string, string> = {
  new: "New",
  contacted: "Contacted",
  matched: "Matched",
  closed: "Closed",
  IB: "IB",
  IGCSE: "IGCSE",
};

const STATUS_TONE: Record<string, "ok" | "warn" | "info" | "danger" | "idle"> = {
  new: "warn",
  contacted: "info",
  matched: "ok",
  closed: "idle",
};

/** `Object.hasOwn`, because a group value arrives from the query string. */
function groupLabel(value: string): string {
  if (!value) return "Not set";
  return Object.hasOwn(GROUP_LABELS, value) ? GROUP_LABELS[value]! : value;
}

function statusTone(value: string): "ok" | "warn" | "info" | "danger" | "idle" {
  return Object.hasOwn(STATUS_TONE, value) ? STATUS_TONE[value]! : "idle";
}

function displayName(row: StudentRow): string {
  const name = [row.user?.firstName, row.user?.lastName].filter(Boolean).join(" ").trim();
  return name || row.user?.username || "Unnamed student";
}

/**
 * Columns, built for who is looking.
 *
 * An owner or lead reads contact details directly — see `canSeeContactDetails`.
 * Everyone else gets the masked value plus a reveal control, which is where the
 * written reason, the daily cap and /admin/logs/reveals do their work. Built per
 * viewer rather than masked in CSS, so the masked string is all that ever
 * reaches the browser and the real value is not in the page source for anybody
 * who opens dev tools.
 *
 * The reveal subjects are the two the server allow-list already knows: a phone
 * belongs to the StudentProfile row, an email to the User row.
 */
function buildColumns(showContact: boolean): Array<LedgerColumn<StudentRow>> {
  return [
    {
      key: "name",
      header: "Student",
      primary: true,
      cell: (row) => displayName(row),
    },
    {
      key: "email",
      header: "Email",
      cell: (row) => {
        const value = row.user?.email;
        if (!value) return "—";
        if (showContact) return value;
        return (
          <RevealField
            masked={maskEmail(value)}
            subjectType="user"
            subjectId={row.user!.id}
            field="email"
            label={`${displayName(row)}'s email`}
          />
        );
      },
    },
    {
      key: "phone",
      header: "Phone",
      hideOnMobile: true,
      cell: (row) => {
        if (!row.phone) return "—";
        if (showContact) return row.phone;
        return (
          <RevealField
            masked={maskPhone(row.phone)}
            subjectType="student"
            subjectId={row.id}
            field="phone"
            label={`${displayName(row)}'s phone number`}
          />
        );
      },
    },
    { key: "curriculum", header: "Curriculum", sortable: true, cell: (row) => row.curriculum || "—" },
    { key: "grade", header: "Grade", sortable: true, cell: (row) => row.grade || "—" },
    {
      key: "subjects",
      header: "Subjects",
      hideOnMobile: true,
      cell: (row) => (row.subjects.length > 0 ? row.subjects.join(", ") : "—"),
    },
    { key: "city", header: "City", sortable: true, hideOnMobile: true, cell: (row) => row.city || "—" },
    { key: "school", header: "School", sortable: true, hideOnMobile: true, cell: (row) => row.school || "—" },
    {
      key: "status",
      header: "Status",
      sortable: true,
      cell: (row) => <StatusDot tone={statusTone(row.status)} label={row.status} />,
    },
    {
      key: "createdAt",
      header: "Signed up",
      sortable: true,
      cell: (row) => <Timestamp value={row.createdAt} />,
    },
  ];
}

export default async function AdminStudentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const viewer = await requireCapability("people.view");
  const query = await searchParams;
  // The viewer's territory: null for owners and global staff.
  const scope = scopeWhere(viewer, "students");

  // Validated, not merely parsed: `parseFilters` only checks the SHAPE.
  // Dropping clauses whose key this page never published is what stops a
  // crafted URL filtering on a column that is not on screen.
  const rawFilter = query[FILTER_PARAM];
  const filters = validateFilters(parseFilters(rawFilter), FILTER_FIELDS, viewer.capabilities);
  const where = withScope(toPrismaWhere(filters, FILTER_FIELDS), scope);
  const sort = parseMultiSort(query, heldSortKeys(STUDENTS, viewer.capabilities));
  const group = parseGroup(query, GROUPABLE_KEYS);
  const page = parsePage(query);

  // Grouping is implemented as ordering, so the group key is forced to the
  // front of orderBy; without it the bands fragment into one row each.
  const grouped = groupedOrderBy(group, sort);
  const orderBy = grouped.length > 0 ? grouped : [{ createdAt: "desc" as const }];
  // Past KEYSET_THRESHOLD rows the default order pages by cursor, never OFFSET.
  const plan = planPage(query, page, grouped.length > 0 ? null : NEWEST_FIRST);
  let pageState = plan.page;

  let rows: StudentRow[] = [];
  let total = 0;
  let counts: Array<{ status: string; count: number }> = [];
  let loadError: string | null = null;

  try {
    const [found, matching, statusCounts] = await Promise.all([
      prisma.studentProfile.findMany({
        where: plan.where ? { AND: [where, plan.where] } : where,
        orderBy: plan.orderBy ?? orderBy,
        skip: plan.skip,
        take: plan.take,
        // Never a blanket select: the User row carries a passwordHash.
        select: {
          id: true,
          userId: true,
          phone: true,
          parentName: true,
          curriculum: true,
          grade: true,
          school: true,
          subjects: true,
          city: true,
          learningModes: true,
          status: true,
          createdAt: true,
          user: {
            select: {
              id: true,
              email: true,
              username: true,
              firstName: true,
              lastName: true,
              deletedAt: true,
            },
          },
        },
      }),
      // A separate count, not `rows.length`: with a page size of 50 the latter
      // is 50 however many match, and every "N matching" downstream is wrong.
      prisma.studentProfile.count({ where }),
      prisma.studentProfile.groupBy({ by: ["status"], where: withScope({}, scope), _count: { _all: true } }),
    ]);
    const shown = finishPage(plan, found, matching, (row) => row.createdAt);
    rows = shown.rows as StudentRow[];
    pageState = shown.page;
    total = matching;
    counts = statusCounts.map((entry) => ({ status: entry.status, count: entry._count._all }));
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "The student tables are not available on this environment yet."
      : error instanceof Error
        ? error.message
        : "Could not load students.";
  }

  // `?inspect=<id>` opens the side panel; the 360° record is one click on from it.
  const inspectId = typeof query.inspect === "string" ? query.inspect : null;

  const [mayEdit, showContact, bulkActions, inspected] = await Promise.all([
    can("students.edit"),
    canSeeContactDetails(),
    // Resolved from the shared registry rather than hardcoded here: until
    // `student.status` is registered this comes back empty, and an empty menu
    // is the honest state — a button that the server would then refuse is not.
    bulkActionsForSurface(SURFACE).catch(() => []),
    inspectId ? loadInspectorRecord({ surface: SURFACE, id: inspectId }).catch(() => null) : Promise.resolve(null),
  ]);

  const byStatus = (status: string) => counts.find((entry) => entry.status === status)?.count ?? 0;
  const allCount = counts.reduce((sum, entry) => sum + entry.count, 0);

  const allColumns = buildColumns(showContact);
  // `?cols=` is the stored/URL preference; an empty one means "follow the
  // page", so a saved view keeps picking up columns added later.
  const selectedColumns = parseColumns(query.cols);
  const columns = applyColumnPreference(allColumns, selectedColumns);
  const groupOptions = GROUPABLE_KEYS.map((key) => ({
    key,
    label: FILTER_FIELDS.find((field) => field.key === key)?.label ?? key,
  }));
  const filterParam = filters.length > 0 ? serialiseFilters(filters) : null;
  const selectable = mayEdit && bulkActions.length > 0;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="People"
        title="Students"
        description="Everybody who signed up to learn. Open a student for their whole record — family, demos, sessions, payments, threads and every change ever made to them."
      />

      <MetricRail
        metrics={[
          { label: "All students", value: allCount, href: BASE_PATH },
          { label: "New", value: byStatus("new"), href: `${BASE_PATH}?f=status:is:new` },
          { label: "Contacted", value: byStatus("contacted"), href: `${BASE_PATH}?f=status:is:contacted` },
          { label: "Matched", value: byStatus("matched"), href: `${BASE_PATH}?f=status:is:matched` },
          { label: "Matching filter", value: total },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Database not reachable" detail={loadError} />
      ) : (
        <LedgerSelectionProvider pageIds={rows.map((row) => row.id)} totalMatching={total}>
          <Ledger
            caption="Students"
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.id}
            getRowLabel={(row) => displayName(row)}
            // The inspector panel first: the record, threads and money at a
            // glance. A student's full 360° spans ten tables, so the panel
            // links on to it rather than trying to hold it.
            getRowHref={(row) => buildHref(BASE_PATH, query, { inspect: row.id })}
            getRowState={(row) =>
              row.user?.deletedAt ? "danger" : row.status === "new" ? "attention" : "idle"
            }
            selectable={selectable}
            multiSort={sort}
            groupBy={group}
            getGroupValue={(row) => {
              if (group === "curriculum") return row.curriculum ?? "";
              if (group === "city") return row.city ?? "";
              return row.status ?? "";
            }}
            getGroupLabel={groupLabel}
            basePath={BASE_PATH}
            query={query}
            total={total}
            pageState={pageState}
            toolbar={
              <div className="flex flex-wrap items-center justify-between gap-2">
                <StudentsViewTabs
                  activeViewId={typeof query.view === "string" ? query.view : null}
                  surfacePath={BASE_PATH}
                  filters={filterParam}
                  sort={sort}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <FilterButton
                    fields={FILTER_FIELDS}
                    clauses={filters}
                    basePath={BASE_PATH}
                    query={query}
                  />
                  <GroupMenu options={groupOptions} current={group} basePath={BASE_PATH} query={query} />
                  <ColumnPickerButton
                    columns={allColumns.map((column) => ({
                      key: column.key,
                      header: column.header,
                      primary: column.primary,
                    }))}
                    selected={selectedColumns}
                    basePath={BASE_PATH}
                    query={query}
                  />
                </div>
              </div>
            }
            banner={
              <>
                <FilterChips
                  clauses={filters}
                  fields={FILTER_FIELDS}
                  basePath={BASE_PATH}
                  query={query}
                />
                {selectable && (
                  <StudentsBulkBar
                    actions={bulkActions}
                    filters={filterParam}
                    totalMatching={total}
                    describedFilters={describeFilters(filters, FILTER_FIELDS)}
                  />
                )}
              </>
            }
            empty={{
              title: filters.length > 0 ? "No students match this filter" : "No students yet",
              detail:
                filters.length > 0
                  ? "Clear a filter above, or widen the date range."
                  : "Students appear here once somebody completes the signup form on /signup.",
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
            inspected ? <InspectorLink href={`${BASE_PATH}/${inspected.id}`}>Open the full record</InspectorLink> : undefined
          }
        />
      )}
    </AdminShell>
  );
}
