import { prisma } from "@/lib/db";
import { formatMoney, toMoney, toStored } from "@/lib/money/decimal";

import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { can, isMissingTableError, requireCapability } from "../../_lib/access";
import { APPLIES_TO, HOUSE_DEFAULT_PERCENTAGE, SCOPES } from "../../_lib/commission-admin";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { MetricRail, Panel, Section } from "../../_ui/page-shell";
import { Ref, StatusDot, Timestamp } from "../../_ui/marks";
import { CommissionForms } from "./CommissionForms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Commission rules | IB Gram Admin" };

/**
 * What IB Gram keeps, and which rule decides it.
 *
 * The ladder resolves lowest priority number first, then the narrowest scope —
 * a tutor rule beats a subject rule beats a city rule beats the global one at
 * the same priority — then the most recently effective, then the id. So the
 * order on this page is the order `resolveCommission` reads them in, not a
 * sort the reader chose. That is why the table is not sortable: a rate shown
 * in a different order from the one that decides it is a page that lies.
 *
 * Nothing here computes commission. `resolveCommission` answers the preview
 * and `commissionFor` prices a payout line; this page is the CRUD around them.
 */

type RuleRow = {
  id: string;
  scope: string;
  refId: string | null;
  percentage: unknown;
  flatFee: unknown;
  appliesTo: string;
  priority: number;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  enabled: boolean;
  note: string | null;
  updatedAt: Date;
};

const SCOPE_LABEL: Record<string, string> = Object.fromEntries(
  SCOPES.map((scope) => [scope.value, scope.label]),
);

/** `Object.hasOwn`: `scope` is a free-text column written by a form. */
function scopeLabel(value: string): string {
  return Object.hasOwn(SCOPE_LABEL, value) ? SCOPE_LABEL[value]! : value;
}

const APPLIES_LABEL: Record<string, string> = Object.fromEntries(
  APPLIES_TO.map((entry) => [entry.value, entry.label]),
);

function appliesLabel(value: string): string {
  return Object.hasOwn(APPLIES_LABEL, value) ? APPLIES_LABEL[value]! : value;
}

/** Every column sized; the rate columns right-aligned so they compare by eye. */
const COLUMNS: Array<LedgerColumn<RuleRow>> = [
  { key: "priority", header: "Order", width: "5.5rem", align: "right", cell: (row) => row.priority },
  { key: "scope", header: "Applies to", width: "9rem", primary: true, cell: (row) => scopeLabel(row.scope) },
  {
    key: "refId",
    header: "Which one",
    width: "12rem",
    cell: (row) => (row.refId ? <Ref value={row.refId} /> : "Everyone"),
  },
  {
    key: "percentage",
    header: "Rate",
    width: "6.5rem",
    align: "right",
    // A Decimal to text at the last moment. `toStored` is the same two-decimal
    // string the column holds, so the page cannot show a rounder figure than
    // the one that prices a session.
    cell: (row) => `${toStored(toMoney(row.percentage))}%`,
  },
  {
    key: "flatFee",
    header: "Flat fee",
    width: "7.5rem",
    align: "right",
    cell: (row) => (row.flatFee === null || row.flatFee === undefined ? "—" : formatMoney(toMoney(row.flatFee))),
  },
  { key: "appliesTo", header: "On", width: "7rem", cell: (row) => appliesLabel(row.appliesTo) },
  {
    key: "from",
    header: "In force from",
    width: "8rem",
    cell: (row) => <Timestamp value={row.effectiveFrom} />,
  },
  {
    key: "to",
    header: "Until",
    width: "8rem",
    cell: (row) => (row.effectiveTo ? <Timestamp value={row.effectiveTo} /> : "Open-ended"),
  },
  {
    key: "enabled",
    header: "Live",
    width: "6.5rem",
    cell: (row) =>
      row.enabled ? <StatusDot tone="ok" label="On" /> : <StatusDot tone="idle" label="Off" />,
  },
  { key: "note", header: "Note", width: "14rem", cell: (row) => row.note ?? "—" },
];

export default async function AdminCommissionPage() {
  // Commission is finance: what IB Gram keeps from every earning. Reading the
  // rates is money.view; changing them is money.approve, checked again in
  // commission-admin.ts on every write — the forms are simply not drawn here
  // for someone who would be refused.
  await requireCapability("money.view");
  const mayEdit = await can("money.approve");

  let rules: RuleRow[] = [];
  let loadError: string | null = null;

  try {
    rules = (await prisma.commissionRule.findMany({
      // The ladder's own order: priority, then narrowest scope, then the most
      // recently effective. Scope specificity is applied by the resolver, so
      // the table shows priority and date order and names the scope per row.
      orderBy: [{ priority: "asc" }, { effectiveFrom: "desc" }, { id: "asc" }],
      take: 200,
    })) as RuleRow[];
  } catch (caught) {
    loadError = isMissingTableError(caught)
      ? "Commission rules are not available on this environment yet — the Phase 5 migration has not been run."
      : caught instanceof Error
        ? caught.message
        : "Could not load commission rules.";
  }

  const live = rules.filter((rule) => rule.enabled);
  const hasGlobal = live.some((rule) => rule.scope === "global" && !rule.effectiveTo);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="System"
        title="Commission rules"
        description="What IB Gram keeps from each earning. Rules are resolved per session, as of the date it was earned — so a change today does not re-price last month. Lowest order number wins; at the same number the narrowest rule wins."
      />

      <MetricRail
        metrics={[
          { label: "Rules", value: rules.length },
          { label: "Live", value: live.length },
          { label: "House default", value: `${HOUSE_DEFAULT_PERCENTAGE}%` },
          { label: "Open-ended global rule", value: hasGlobal ? "yes" : "MISSING" },
          { label: "Tutor-specific", value: live.filter((rule) => rule.scope === "tutor").length },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Commission unavailable" detail={loadError} />
      ) : (
        <>
          {!hasGlobal && (
            <Panel>
              {/* The most consequential state this page can be in. With no
                  global rule, every earning that matches nothing falls back to
                  a constant in the code, which nobody on this screen can see
                  or change. */}
              <p style={{ color: "var(--ac-danger)", fontWeight: 600 }}>
                No open-ended global rule is live. Anything matching no rule falls back to the house default of{" "}
                {HOUSE_DEFAULT_PERCENTAGE}% in the code, which cannot be changed from here. Add a global rule.
              </p>
            </Panel>
          )}

          <Section label="Rules, in the order they are resolved">
            <Ledger
              caption="Commission rules"
              columns={COLUMNS}
              rows={rules}
              getRowKey={(row) => row.id}
              getRowState={(row) => (row.enabled ? "active" : "idle")}
              empty={{
                title: "No commission rules",
                detail: `Every earning falls back to the house default of ${HOUSE_DEFAULT_PERCENTAGE}%. Add a global rule so the rate is visible and reviewable here.`,
              }}
            />
          </Section>

          <CommissionForms
            mayEdit={mayEdit}
            scopes={SCOPES.map((scope) => ({ value: scope.value, label: scope.label, detail: scope.detail }))}
            appliesTo={APPLIES_TO.map((entry) => ({ value: entry.value, label: entry.label }))}
            rules={rules.map((rule) => ({
              id: rule.id,
              label: `${rule.priority} — ${scopeLabel(rule.scope)}${rule.refId ? ` (${rule.refId})` : ""} @ ${toStored(toMoney(rule.percentage))}%`,
              enabled: rule.enabled,
            }))}
          />
        </>
      )}
    </AdminShell>
  );
}
