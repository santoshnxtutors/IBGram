import { prisma } from "@/lib/db";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { requireCapability, can, canSeeContactDetails } from "../_lib/access";
import { listMacros } from "../_lib/macros";
import { querySurface } from "../_lib/surface-query";
import { scopeWhere, withScope } from "../_lib/scope";
import { exportNeedsApproval } from "../_lib/audit";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { applyColumnPreference } from "../_ui/ledger-state";
import { parseColumns } from "../_lib/saved-views";
import { LedgerSelectionProvider } from "../_ui/LedgerSelection";
import { MacroMenu } from "../_ui/MacroMenu";
import { MetricRail } from "../_ui/page-shell";
import { StatusDot, Timestamp } from "../_ui/marks";
import { maskEmail, maskPhone } from "../_lib/masking";
import { RevealField } from "../_ui/RevealField";
import { InlineEdit } from "../_ui/InlineEdit";
import { Inspector } from "../_ui/Inspector";
import { loadInspectorRecord } from "../_lib/inspector";
import { ExportButton } from "../_ui/ExportButton";
import { FilterButton } from "../_ui/FilterSheet";
import { FilterChips } from "../_ui/FilterChips";
import { GroupMenu } from "../_ui/GroupMenu";
import { ColumnPickerButton } from "../_ui/ColumnPicker";
import { LeadRecordActions, LeadsBulkBar } from "./LeadsBulkBar";
import { LeadsViewTabs } from "./LeadsViewTabs";

export const dynamic = "force-dynamic";
export const metadata = { title: "Leads & messages | IB Gram Admin" };

const SURFACE = "leads";
const BASE_PATH = "/admin/leads";

type LeadRow = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  inquiryType: string | null;
  status: string;
  sourcePage: string | null;
  createdAt: Date;
};

const GROUP_LABELS: Record<string, string> = {
  new: "New",
  reviewing: "Reviewing",
  contacted: "Contacted",
  closed: "Closed",
  spam: "Spam",
};

const STATUS_TONE: Record<string, "ok" | "warn" | "info" | "danger" | "idle"> = {
  new: "warn",
  reviewing: "info",
  contacted: "ok",
  closed: "idle",
  spam: "danger",
};

/**
 * Columns, built for who is looking.
 *
 * An owner or lead reads contact details directly — see `canSeeContactDetails`.
 * Everyone else gets the masked value plus a reveal control, which is where
 * the written reason, the daily cap and /admin/logs/reveals do their work.
 * Building the columns per viewer rather than masking in CSS matters: the
 * masked string is all that ever reaches the browser, so the real value is not
 * sitting in the page source for anyone who opens dev tools.
 */
const LEAD_STATUS_OPTIONS = [
  { value: "new", label: "New" },
  { value: "reviewing", label: "Reviewing" },
  { value: "contacted", label: "Contacted" },
  { value: "closed", label: "Closed" },
  { value: "spam", label: "Spam" },
];

function buildColumns(showContact: boolean, mayEdit: boolean): Array<LedgerColumn<LeadRow>> {
  const contact = (
    row: LeadRow,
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
        subjectType="lead"
        subjectId={row.id}
        field={field}
        label={label}
      />
    );
  };

  return [
    { key: "name", header: "Name", primary: true, sortable: true, cell: (row) => row.name },
    {
      key: "email",
      header: "Email",
      sortable: true,
      cell: (row) => contact(row, "email", maskEmail(row.email), `${row.name}'s email`),
    },
    {
      key: "phone",
      header: "Phone",
      hideOnMobile: true,
      cell: (row) => contact(row, "phone", maskPhone(row.phone), `${row.name}'s phone number`),
    },
    {
      key: "status",
      header: "Status",
      sortable: true,
      // Editable in place for anyone who can manage leads: moving a lead from
      // "new" to "contacted" is the single most common action on this table,
      // and routing it through a detail page for one field is the friction the
      // ledger exists to remove. Still audited — InlineEdit writes through the
      // same mutate() path as everything else.
      cell: (row) =>
        mayEdit ? (
          <InlineEdit
            editKey="lead.status"
            id={row.id}
            value={row.status}
            options={LEAD_STATUS_OPTIONS}
            label={`${row.name}'s status`}
            type="enum"
          />
        ) : (
          <StatusDot tone={STATUS_TONE[row.status] ?? "idle"} label={row.status} />
        ),
    },
    { key: "inquiryType", header: "Enquiry", hideOnMobile: true, cell: (row) => row.inquiryType ?? "—" },
    { key: "sourcePage", header: "From", hideOnMobile: true, cell: (row) => row.sourcePage ?? "—" },
    {
      key: "createdAt",
      header: "Received",
      sortable: true,
      cell: (row) => <Timestamp value={row.createdAt} />,
    },
  ];
}

export default async function AdminLeadsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const viewer = await requireCapability("leads.view");
  const query = await searchParams;

  let result: Awaited<ReturnType<typeof querySurface<LeadRow>>> = null;
  let counts: Array<{ status: string; _count: number }> = [];
  let loadError: string | null = null;

  try {
    // The viewer's territory narrows the rows and the rail alike.
    result = await querySurface<LeadRow>(SURFACE, query, viewer);
    const grouped = await prisma.contactLead.groupBy({
      by: ["status"],
      where: withScope({}, scopeWhere(viewer, "leads")),
      _count: { _all: true },
    });
    counts = grouped.map((entry) => ({ status: entry.status, _count: entry._count._all }));
  } catch (error) {
    loadError = error instanceof Error ? error.message : "Could not load leads.";
  }

  if (!result && !loadError) loadError = "The leads surface is not configured.";

  const rows = result?.rows ?? [];
  const total = result?.total ?? 0;
  const byStatus = (status: string) => counts.find((entry) => entry.status === status)?._count ?? 0;
  const allCount = counts.reduce((sum, entry) => sum + entry._count, 0);

  // `?inspect=<id>` is what opens the panel, so the open record is part of the
  // page's URL state like everything else — a pasted link reopens it.
  const inspectId = typeof query.inspect === "string" ? query.inspect : null;

  const [mayManage, showContact, macros, inspected] = await Promise.all([
    can("leads.manage"),
    canSeeContactDetails(),
    listMacros(SURFACE).catch(() => []),
    inspectId
      ? loadInspectorRecord({ surface: SURFACE, id: inspectId }).catch(() => null)
      : Promise.resolve(null),
  ]);
  const allColumns = buildColumns(showContact, mayManage);
  // `?cols=` is the stored/URL preference; an empty one means "follow the
  // surface", so a saved view keeps picking up columns added later.
  const selectedColumns = parseColumns(query.cols);
  const columns = applyColumnPreference(allColumns, selectedColumns);
  // Derived from the surface, so the menu can never offer a column that
  // parseGroup would then refuse — the failure mode would be a click that
  // silently does nothing.
  const groupOptions = (result?.surface.groupableKeys ?? []).map((key) => ({
    key,
    label: result?.surface.filterFields.find((field) => field.key === key)?.label ?? key,
  }));

  // The export gate is evaluated on the server: the threshold and the PII rule
  // live in a server-only module, and a client deciding whether it needs
  // approval would be a client deciding whether to ask permission.
  const containsPii = true; // every lead row carries a name, email and phone
  const needsApproval = exportNeedsApproval(total, containsPii);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Demand"
        title="Leads & messages"
        description="Enquiries from the public contact form. Filter, work them as a queue, and act on many at once — every bulk change is reversible for 7 days."
      />

      <MetricRail
        metrics={[
          { label: "All enquiries", value: allCount, href: BASE_PATH },
          { label: "New", value: byStatus("new"), href: `${BASE_PATH}?f=status:is:new` },
          { label: "Reviewing", value: byStatus("reviewing"), href: `${BASE_PATH}?f=status:is:reviewing` },
          { label: "Contacted", value: byStatus("contacted"), href: `${BASE_PATH}?f=status:is:contacted` },
          { label: "Matching filter", value: total },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Database not reachable" detail={loadError} />
      ) : (
        <LedgerSelectionProvider pageIds={rows.map((row) => row.id)} totalMatching={total}>
          <Ledger
            caption="Leads and messages"
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.id}
            getRowLabel={(row) => row.name}
            getRowHref={(row) => `${BASE_PATH}?${new URLSearchParams({
              ...Object.fromEntries(
                Object.entries(query).filter(
                  ([key, value]) => typeof value === "string" && key !== "inspect",
                ) as Array<[string, string]>,
              ),
              inspect: row.id,
            }).toString()}`}
            getRowState={(row) => (row.status === "new" ? "attention" : "idle")}
            selectable={mayManage}
            multiSort={result?.sort ?? []}
            groupBy={result?.group ?? null}
            getGroupValue={(row) => String(row[(result?.group ?? "status") as keyof LeadRow] ?? "")}
            getGroupLabel={(value) => GROUP_LABELS[value] ?? (value || "Not set")}
            basePath={BASE_PATH}
            query={query}
            total={total}
            pageState={result?.page}
            toolbar={
              <div className="flex flex-wrap items-center justify-between gap-2">
                <LeadsViewTabs
                  activeViewId={typeof query.view === "string" ? query.view : null}
                  surfacePath={BASE_PATH}
                  filters={result?.filterParam ?? null}
                  sort={result?.sort ?? []}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <FilterButton
                    fields={result?.surface.filterFields ?? []}
                    clauses={result?.filters ?? []}
                    basePath={BASE_PATH}
                    query={query}
                  />
                  <GroupMenu
                    options={groupOptions}
                    current={result?.group ?? null}
                    basePath={BASE_PATH}
                    query={query}
                  />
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
                  {mayManage && (
                    <MacroMenu surface={SURFACE} entityType="ContactLead" macros={macros} />
                  )}
                  <ExportButton
                    surface={SURFACE}
                    noun="leads"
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
                  fields={result?.surface.filterFields ?? []}
                  basePath={BASE_PATH}
                  query={query}
                />
                {mayManage && (
                  <LeadsBulkBar
                    filters={result?.filterParam ?? null}
                    totalMatching={total}
                    macros={macros}
                    describedFilters={result?.describedFilters ?? []}
                  />
                )}
              </>
            }
            empty={{
              title: (result?.filters.length ?? 0) > 0 ? "No leads match this filter" : "No enquiries yet",
              detail:
                (result?.filters.length ?? 0) > 0
                  ? "Clear a filter above, or widen the date range."
                  : "Enquiries submitted through the public contact form appear here.",
            }}
          />
        </LedgerSelectionProvider>
      )}

      {inspectId && (
        <Inspector
          record={inspected}
          basePath={BASE_PATH}
          query={query}
          actions={inspected && mayManage ? <LeadRecordActions id={inspected.id} macros={macros} /> : undefined}
        />
      )}
    </AdminShell>
  );
}
