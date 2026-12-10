import { prisma } from "@/lib/db";
import { DUE_SOON_MINUTES, slaSpine, slaView } from "@/lib/leads/sla";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import {
  canSeeContactDetails,
  getStaffContext,
  isMissingTableError,
  requireCapability,
} from "../_lib/access";
import { maskEmail, maskPhone } from "../_lib/masking";
import { activeViewIdFrom, listViews, parseColumns, viewHref } from "../_lib/saved-views";
import { getSurface, heldSortKeys } from "../_lib/surfaces";
import { scopeWhere, withScope } from "../_lib/scope";
import { SavedViewTabs, type SavedViewTab } from "../_ui/SavedViewTabs";
import { ColumnPickerButton } from "../_ui/ColumnPicker";
import { FilterButton } from "../_ui/FilterSheet";
import { FilterChips } from "../_ui/FilterChips";
import { GroupMenu } from "../_ui/GroupMenu";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { MetricRail } from "../_ui/page-shell";
import { RevealField } from "../_ui/RevealField";
import {
  FILTER_PARAM,
  heldFields,
  parseFilters,
  serialiseFilters,
  toPrismaWhere,
  validateFilters,
} from "../_ui/ledger-filters";
import {
  applyColumnPreference,
  buildHref,
  groupedOrderBy,
  offsetFor,
  parseGroup,
  parseMultiSort,
  parsePage,
  serialiseMultiSort,
} from "../_ui/ledger-state";
import { Money, StatusDot, Timestamp, type DotTone } from "../_ui/marks";
import { nextLeadId } from "../_lib/lead-actions";
import { STAGES } from "../_lib/lead-stages";
import { LeadRowActions, LeadValueControl, NextActionControl, NextItemBar } from "./LeadActions";
import { revealSubject } from "./subject";

export const dynamic = "force-dynamic";
export const metadata = { title: "Demand desk | IB Gram Admin" };

const SURFACE = "demand";
const BASE_PATH = "/admin/demand";

/**
 * The demand desk.
 *
 * Four intake tables arrive through four different public forms and none of
 * them carries an owner, a stage or a clock. `Lead` adds exactly those three
 * things, keyed to the source row, so this page can show one queue instead of
 * four tables that each need their own mental model.
 *
 * /admin/leads is still the right place to READ a contact message. This is the
 * right place to WORK one: who owns it, how long it has been waiting, and what
 * happens if nobody touches it.
 */
const surface = getSurface(SURFACE);
// Module scope, so a missing registry entry fails the build rather than every
// request: this page cannot render without the allow-list.
if (!surface) throw new Error('The "demand" surface is missing from _lib/surfaces.ts.');

const DEMAND = surface;
const FILTER_FIELDS = surface.filterFields;
const GROUPABLE_KEYS = surface.groupableKeys;

const STAGE_TONE: Record<string, DotTone> = {
  new: "warn",
  contacted: "info",
  qualified: "info",
  demo: "info",
  won: "ok",
  lost: "idle",
};

const STAGE_LABEL: Record<string, string> = {
  new: "New",
  contacted: "Contacted",
  qualified: "Qualified",
  demo: "Demo booked",
  won: "Won",
  lost: "Lost",
};

const SOURCE_LABEL: Record<string, string> = {
  ContactLead: "Contact form",
  DemoRequest: "Demo request",
  Tutor: "Tutor application",
  JobApplication: "Job application",
};

/** `Object.hasOwn`, because these keys arrive from the database and the URL. */
function stageTone(value: string): DotTone {
  return Object.hasOwn(STAGE_TONE, value) ? STAGE_TONE[value]! : "idle";
}
function stageLabel(value: string): string {
  return Object.hasOwn(STAGE_LABEL, value) ? STAGE_LABEL[value]! : value;
}
function sourceLabel(value: string): string {
  return Object.hasOwn(SOURCE_LABEL, value) ? SOURCE_LABEL[value]! : value;
}

type Row = {
  id: string;
  sourceType: string;
  sourceId: string;
  stage: string;
  source: string | null;
  subject: string | null;
  curriculum: string | null;
  city: string | null;
  value: unknown;
  currency: string;
  slaDueAt: Date | null;
  firstResponseAt: Date | null;
  slaBreachedAt: Date | null;
  nextActionAt: Date | null;
  closedAt: Date | null;
  createdAt: Date;
  owner: { id: string; user: { username: string; firstName: string | null; lastName: string | null } } | null;
  /** Resolved from the intake table in a second pass — see `attachPeople`. */
  person?: { name: string; email: string | null; phone: string | null };
};

function ownerLabel(owner: Row["owner"]): string {
  if (!owner) return "Unassigned";
  const name = [owner.user.firstName, owner.user.lastName].filter(Boolean).join(" ").trim();
  return name || owner.user.username;
}

/**
 * The name to print for a lead, masked on the same rule as the cells beside it.
 *
 * `attachPeople` falls back to the EMAIL ADDRESS when the intake row records no
 * name — a job application with blank names, a demo request from a student who
 * never set one (User.firstName/lastName are both nullable). Printed raw, the
 * "Who" column then shows in full the address the Email column next to it is
 * masking behind an audited reveal, which makes that control decoration.
 *
 * Compared exactly rather than sniffed for an "@": the fallback assigns the
 * email itself, so equality is the precise test for "this is not a name".
 */
function personName(row: Row, showContact: boolean): string {
  const name = row.person?.name ?? "Unknown";
  if (showContact || !row.person?.email) return name;
  return name === row.person.email ? maskEmail(name) : name;
}

/** Prisma Decimal arrives as an object; `Number` on null would be 0. */
function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * The person behind each lead, fetched per intake table.
 *
 * One grouped query per source type rather than a join: `Lead.sourceId` points
 * at four different tables and no foreign key can express that. Batched by
 * type so a page of 50 costs at most four extra reads, not fifty.
 */
async function attachPeople(rows: Row[]): Promise<void> {
  const byType = new Map<string, string[]>();
  for (const row of rows) {
    const list = byType.get(row.sourceType) ?? [];
    list.push(row.sourceId);
    byType.set(row.sourceType, list);
  }

  const found = new Map<string, { name: string; email: string | null; phone: string | null }>();
  const key = (type: string, id: string) => `${type}:${id}`;

  await Promise.all(
    [...byType.entries()].map(async ([type, ids]) => {
      // Each branch names its own columns. A blanket select on Tutor or
      // JobApplication would pull far more than a queue row needs.
      try {
        if (type === "ContactLead") {
          const rowsFound = await prisma.contactLead.findMany({
            where: { id: { in: ids } },
            select: { id: true, name: true, email: true, phone: true },
          });
          for (const r of rowsFound) found.set(key(type, r.id), { name: r.name, email: r.email, phone: r.phone });
        } else if (type === "Tutor") {
          const rowsFound = await prisma.tutor.findMany({
            where: { id: { in: ids } },
            select: { id: true, displayName: true, email: true, phone: true },
          });
          for (const r of rowsFound) found.set(key(type, r.id), { name: r.displayName, email: r.email, phone: r.phone });
        } else if (type === "JobApplication") {
          const rowsFound = await prisma.jobApplication.findMany({
            where: { id: { in: ids } },
            select: { id: true, firstName: true, lastName: true, email: true, phone: true },
          });
          for (const r of rowsFound) {
            found.set(key(type, r.id), {
              name: [r.firstName, r.lastName].filter(Boolean).join(" ") || r.email,
              email: r.email,
              phone: r.phone,
            });
          }
        } else if (type === "DemoRequest") {
          const rowsFound = await prisma.demoRequest.findMany({
            where: { id: { in: ids } },
            select: {
              id: true,
              student: { select: { email: true, firstName: true, lastName: true } },
            },
          });
          for (const r of rowsFound) {
            const name = [r.student?.firstName, r.student?.lastName].filter(Boolean).join(" ").trim();
            found.set(key(type, r.id), {
              name: name || r.student?.email || "Unknown",
              email: r.student?.email ?? null,
              phone: null,
            });
          }
        }
      } catch {
        // One missing intake table must not blank the whole desk. The rows
        // still render with their stage, owner and clock, which is the part
        // this page exists for.
      }
    }),
  );

  for (const row of rows) {
    row.person = found.get(key(row.sourceType, row.sourceId)) ?? {
      name: "Unknown",
      email: null,
      phone: null,
    };
  }
}

function buildColumns(
  showContact: boolean,
  now: Date,
  viewerStaffId: string | null,
  showValue: boolean,
): Array<LedgerColumn<Row>> {
  const columns: Array<LedgerColumn<Row>> = [
    {
      key: "person",
      header: "Who",
      width: "15rem",
      primary: true,
      cell: (row) => personName(row, showContact),
    },
    {
      key: "sourceType",
      header: "Arrived as",
      width: "11rem",
      sortable: true,
      cell: (row) => sourceLabel(row.sourceType),
    },
    {
      key: "stage",
      header: "Stage",
      width: "10rem",
      sortable: true,
      cell: (row) => <StatusDot tone={stageTone(row.stage)} label={stageLabel(row.stage)} />,
    },
    {
      key: "sla",
      header: "Clock",
      width: "10rem",
      cell: (row) => {
        const view = slaView(row, now);
        if (view.state === "none") return "—";
        if (view.state === "stopped") return <StatusDot tone="ok" label="Answered" />;
        if (view.state === "breached") return <StatusDot tone="danger" label="Breached" />;
        const mins = Math.max(0, Math.round(view.minutesRemaining ?? 0));
        return <StatusDot tone={view.state === "due-soon" ? "warn" : "idle"} label={`${mins}m left`} />;
      },
    },
    {
      key: "owner",
      header: "Owner",
      width: "12rem",
      cell: (row) => ownerLabel(row.owner),
    },
    {
      key: "nextActionAt",
      header: "Next action",
      width: "13rem",
      cell: (row) => (
        <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
          {row.nextActionAt && !row.closedAt && row.nextActionAt <= now ? (
            <StatusDot tone="danger" label="Overdue" />
          ) : null}
          <Timestamp value={row.nextActionAt} />
          {!row.closedAt && <NextActionControl leadId={row.id} isSet={Boolean(row.nextActionAt)} />}
        </span>
      ),
    },
    {
      key: "email",
      header: "Email",
      width: "14rem",
      cell: (row) => {
        const value = row.person?.email;
        if (!value) return "—";
        if (showContact) return value;
        const subject = revealSubject(row);
        // Masked with no control where no allow-listed record holds it.
        if (!subject) return maskEmail(value);
        return (
          <RevealField
            masked={maskEmail(value)}
            subjectType={subject.type}
            subjectId={subject.id}
            field="email"
            label={`${personName(row, showContact)}'s email`}
          />
        );
      },
    },
    {
      key: "phone",
      header: "Phone",
      width: "12rem",
      cell: (row) => {
        const value = row.person?.phone;
        if (!value) return "—";
        if (showContact) return value;
        const subject = revealSubject(row);
        // Masked with no control where no allow-listed record holds it.
        if (!subject) return maskPhone(value);
        return (
          <RevealField
            masked={maskPhone(value)}
            subjectType={subject.type}
            subjectId={subject.id}
            field="phone"
            label={`${personName(row, showContact)}'s phone`}
          />
        );
      },
    },
    { key: "subject", header: "Subject", width: "11rem", cell: (row) => row.subject || "—" },
    { key: "city", header: "City", width: "10rem", sortable: true, cell: (row) => row.city || "—" },
    {
      key: "value",
      header: "Value",
      width: "9rem",
      align: "right",
      sortable: true,
      cell: (row) => {
        const amount = toNumber(row.value);
        return (
          <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: "6px" }}>
            {amount === null ? "—" : <Money amount={amount} currency={row.currency} />}
            <LeadValueControl
              leadId={row.id}
              value={amount === null ? null : String(row.value)}
              currency={row.currency}
            />
          </span>
        );
      },
    },
    {
      key: "createdAt",
      header: "Arrived",
      width: "8rem",
      sortable: true,
      cell: (row) => <Timestamp value={row.createdAt} />,
    },
    {
      // The queue action, in the row. A desk where the only way to act is to
      // open a record is a desk nobody works from.
      key: "act",
      header: "",
      width: "17rem",
      cell: (row) => (
        <LeadRowActions
          leadId={row.id}
          stage={row.stage}
          isMine={row.owner?.id === viewerStaffId}
          answered={Boolean(row.firstResponseAt || row.closedAt)}
          stages={STAGES}
        />
      ),
    },
  ];
  // Money: no column, no edit control, not even a header, without money.view.
  return showValue ? columns : columns.filter((column) => column.key !== "value");
}

export default async function AdminDemandPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const viewer = await requireCapability("leads.view");
  const query = await searchParams;
  const now = new Date();

  /**
   * A lead's value is money. Without `money.view` it is not selected, and it
   * leaves the allow-lists too: a "value over 50,000" filter or a value sort
   * would tell them the amount as surely as the column would.
   */
  const showValue = viewer.capabilities.has("money.view");
  // Read off the field's own `capability`, so a money field added to the
  // surface later is withheld here without anyone remembering to.
  const filterFields = heldFields(FILTER_FIELDS, viewer.capabilities);
  const sortableKeys = heldSortKeys(DEMAND, viewer.capabilities);

  const filters = validateFilters(parseFilters(query[FILTER_PARAM]), FILTER_FIELDS, viewer.capabilities);
  const filterWhere = toPrismaWhere(filters, filterFields);
  // The viewer's territory and record reach (null for owners and global staff)
  // narrow the queue, every count on the rail, and what "next" hands out.
  const scope = scopeWhere(viewer, "demand");
  const where = withScope(filterWhere, scope);
  const activeViewId = activeViewIdFrom(query);
  const sort = parseMultiSort(query, sortableKeys);
  const group = parseGroup(query, GROUPABLE_KEYS);
  const page = parsePage(query);

  const grouped = groupedOrderBy(group, sort);
  // Oldest first by default: a demand desk is a queue, and the thing most at
  // risk of breaching is the thing that has been waiting longest.
  const orderBy = grouped.length > 0 ? grouped : [{ createdAt: "asc" as const }];

  let rows: Row[] = [];
  let total = 0;
  let loadError: string | null = null;
  let unowned = 0;
  let breached = 0;
  let dueSoon = 0;
  let open = 0;
  /**
   * How many rows the queue being WORKED still holds.
   *
   * The same as `open` on the unfiltered desk, and deliberately not the same
   * once a saved view is applied: a work-order bar reading "137 waiting" above
   * a four-row queue tells the operator nothing about the work in front of
   * them, and "next" would walk straight out of the view they opened.
   */
  let queueOpen = 0;

  try {
    const [found, matching, unownedCount, breachedCount, dueSoonCount, openCount, queueOpenCount] = await Promise.all([
      prisma.lead.findMany({
        where,
        orderBy,
        skip: offsetFor(page),
        take: page.pageSize,
        select: {
          id: true,
          sourceType: true,
          sourceId: true,
          stage: true,
          source: true,
          subject: true,
          curriculum: true,
          city: true,
          value: showValue,
          currency: true,
          slaDueAt: true,
          firstResponseAt: true,
          slaBreachedAt: true,
          nextActionAt: true,
          closedAt: true,
          createdAt: true,
          owner: {
            select: {
              id: true,
              // Named columns: the User row carries a passwordHash.
              user: { select: { username: true, firstName: true, lastName: true } },
            },
          },
        },
      }),
      prisma.lead.count({ where }),
      prisma.lead.count({ where: withScope({ ownerId: null, closedAt: null }, scope) }),
      prisma.lead.count({ where: withScope({ slaBreachedAt: { not: null }, closedAt: null }, scope) }),
      prisma.lead.count({
        where: withScope(
          {
            closedAt: null,
            firstResponseAt: null,
            slaBreachedAt: null,
            slaDueAt: { not: null, lte: new Date(now.getTime() + DUE_SOON_MINUTES * 60_000) },
          },
          scope,
        ),
      }),
      prisma.lead.count({ where: withScope({ closedAt: null }, scope) }),
      // Skipped entirely when nothing is filtered, where the answer is already
      // `openCount` — a seventh round trip for a number we hold.
      filters.length > 0
        ? prisma.lead.count({ where: { AND: [where, { closedAt: null }] } })
        : Promise.resolve(null),
    ]);

    rows = found as Row[];
    total = matching;
    unowned = unownedCount;
    breached = breachedCount;
    dueSoon = dueSoonCount;
    open = openCount;
    queueOpen = queueOpenCount ?? openCount;

    await attachPeople(rows);
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "The demand tables are not available on this environment yet. Apply the Phase 4 migration."
      : error instanceof Error
        ? error.message
        : "Could not load the demand desk.";
  }

  const showContact = await canSeeContactDetails();

  /**
   * The next thing to work on, who it can be handed to, and which saved views
   * are available as queues.
   *
   * All resolved server-side and all tolerated as failures: the desk must
   * still render its queue if the work-order lookup or the view list is
   * unavailable, because reading the queue is the part that cannot be allowed
   * to break.
   *
   * `nextLeadId` is given the compiled filter, so "next" means next in THIS
   * queue. Without it, an operator working the "Breached, Gurgaon" view gets
   * handed a lead that view does not contain — which is browsing a table with
   * extra steps, not working a queue. It adds the viewer's own territory and
   * reach itself, so the filter goes without them.
   */
  const [nextId, assignees, views, staffCtx] = await Promise.all([
    nextLeadId(filterWhere).catch(() => null),
    prisma.staffMember
      .findMany({
        where: { status: "active" },
        orderBy: { createdAt: "asc" },
        take: 50,
        select: { id: true, user: { select: { username: true, firstName: true, lastName: true } } },
      })
      .then((staff) =>
        staff.map((row) => ({
          id: row.id,
          label:
            [row.user.firstName, row.user.lastName].filter(Boolean).join(" ").trim() ||
            row.user.username,
        })),
      )
      .catch(() => [] as Array<{ id: string; label: string }>),
    listViews({ surface: SURFACE }).catch(() => []),
    getStaffContext().catch(() => null),
  ]);
  /**
   * Built from the current query rather than from BASE_PATH, so pressing
   * "next" keeps the view, filter and sort you are working inside. `page` is
   * dropped: the next item is resolved against the whole queue, not the slice
   * on screen, so carrying `?page=4` would land on a page that need not
   * contain it.
   */
  const nextHref = nextId ? buildHref(BASE_PATH, query, { focus: nextId, page: null }) : null;
  const activeView = views.find((view) => view.id === activeViewId) ?? null;
  const viewTabs: SavedViewTab[] = views.map((view) => ({
    id: view.id,
    name: view.name,
    href: viewHref(BASE_PATH, view),
    shared: view.shared,
    pinned: view.pinned,
    workOrder: view.workOrder,
    mine: view.mine,
    ownerLabel: view.ownerLabel,
    // Only the active view can carry a resolved next item: `nextId` was looked
    // up against the filter currently in the URL, which is this view's. The
    // others fall back to their own href, which the tab strip already does.
    workNextHref: view.id === activeViewId ? nextHref : null,
  }));
  /**
   * What the work-order bar calls the queue it is counting. An ad-hoc filter
   * has no name, so it is described rather than left unmentioned — "12 waiting"
   * next to a filtered table otherwise reads as the whole desk.
   *
   * Keyed off the APPLIED filter, not off `?view=`: a hand-typed
   * `/admin/demand?view=x` with no `f=` shows every row, and naming the view
   * there would caption the desk's own count with somebody's queue.
   */
  const queueName = filters.length > 0 ? (activeView?.name ?? "this filter") : null;
  /**
   * Which lead the bar's hand-over acts on, and its name in the control.
   *
   * "Hand over to…" above a 50-row table is an assignment the operator cannot
   * check before making — and the row that happens to sort first is rarely the
   * one being worked. The focused lead wins where it is on screen, which is the
   * one case where the desk knows.
   *
   * ponytail: `?focus=` is resolved against the whole queue, so the lead can be
   * off this page; naming the row in the control is what keeps that honest.
   */
  const focusId = typeof query.focus === "string" ? query.focus : null;
  const barRow = rows.find((row) => row.id === focusId) ?? rows[0] ?? null;
  const allColumns = buildColumns(showContact, now, viewer.staffId, showValue);
  const columns = applyColumnPreference(allColumns, parseColumns(query.cols));
  const groupOptions = GROUPABLE_KEYS.map((key) => ({
    key,
    label: filterFields.find((field) => field.key === key)?.label ?? key,
  }));
  const filterParam = filters.length > 0 ? serialiseFilters(filters) : null;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Demand"
        title="Demand desk"
        description="Every enquiry from every form, in one queue — who owns it, how long it has been waiting, and what breaches next. Oldest first, because that is what is most at risk."
      />

      <MetricRail
        metrics={[
          { label: "Open", value: open, href: BASE_PATH },
          { label: "Unassigned", value: unowned, href: `${BASE_PATH}?f=owner:empty` },
          { label: "Breached", value: breached, href: `${BASE_PATH}?f=slaBreachedAt:notEmpty` },
          { label: "Due soon", value: dueSoon },
          { label: "Matching filter", value: total },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Demand desk unavailable" detail={loadError} />
      ) : (
        <Ledger
          caption="Demand"
          columns={columns}
          rows={rows}
          getRowKey={(row) => row.id}
          getRowLabel={(row) => (row.person ? personName(row, showContact) : row.id)}
          // The spine IS the SLA. A breach paints the row red, which is the
          // whole point of stamping breaches rather than deriving them.
          getRowState={(row) => slaSpine(slaView(row, now).state)}
          multiSort={sort}
          groupBy={group}
          getGroupValue={(row) => {
            if (group === "sourceType") return row.sourceType;
            if (group === "city") return row.city ?? "";
            return row.stage;
          }}
          getGroupLabel={(value) => (group === "sourceType" ? sourceLabel(value) : stageLabel(value) || "Not set")}
          basePath={BASE_PATH}
          query={query}
          total={total}
          pageState={page}
          banner={
            <>
              <NextItemBar
                nextHref={nextHref}
                queueSize={queueOpen}
                queueName={queueName}
                assignees={assignees}
                leadId={barRow?.id ?? null}
                leadLabel={barRow ? personName(barRow, showContact) : null}
              />
              <FilterChips clauses={filters} fields={filterFields} basePath={BASE_PATH} query={query} />
            </>
          }
          toolbar={
            <div className="flex flex-wrap items-center justify-between gap-2">
              {/*
                Queues are saved views. A view marked "work as a queue" grows a
                "Work next" link here pointing at `nextHref` — the lead the
                server picked out of THIS view, not out of the whole desk.
              */}
              <SavedViewTabs
                surface={SURFACE}
                surfacePath={BASE_PATH}
                activeViewId={activeViewId}
                views={viewTabs}
                allHref={BASE_PATH}
                allLabel="Whole desk"
                // Saving a view writes a row owned by a StaffMember. The
                // cutover owner signs in with an `env:` id that has no such
                // row, so the control is hidden rather than offered and then
                // refused by a foreign key.
                canSave={Boolean(staffCtx && !staffCtx.staffId.startsWith("env:"))}
                current={{
                  filters: filterParam,
                  columns: parseColumns(query.cols),
                  sort: serialiseMultiSort(sort),
                  density: "cozy",
                }}
              />
              <div className="flex flex-wrap items-center gap-2">
                <FilterButton fields={filterFields} clauses={filters} basePath={BASE_PATH} query={query} />
                <GroupMenu options={groupOptions} current={group} basePath={BASE_PATH} query={query} />
                <ColumnPickerButton
                  columns={allColumns.map((c) => ({ key: c.key, header: c.header, primary: c.primary }))}
                  selected={parseColumns(query.cols)}
                  basePath={BASE_PATH}
                  query={query}
                />
              </div>
            </div>
          }
          empty={{
            title: filterParam ? "No demand matches this filter" : "Nothing waiting",
            detail: filterParam
              ? "Clear a filter above to widen the queue."
              : "Enquiries from the contact form, demo requests, tutor applications and job applications all land here the moment they arrive.",
          }}
        />
      )}
    </AdminShell>
  );
}
