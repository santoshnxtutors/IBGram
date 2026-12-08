import { notFound } from "next/navigation";

import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { retentionDryRun, type RetentionRow } from "../../_lib/retention";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { Timestamp } from "../../_ui/marks";
import { MetricRail, Section } from "../../_ui/page-shell";
import { ReasonActionButton } from "../../_ui/ReasonActionButton";
import { purgeRetentionAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Data retention | IB Gram Admin" };

const COLUMNS: Array<LedgerColumn<RetentionRow>> = [
  {
    key: "what",
    header: "Data",
    width: "18rem",
    primary: true,
    cell: (row) => (
      <span style={{ display: "inline-flex", flexDirection: "column", gap: "2px" }}>
        <span style={{ fontWeight: 600 }}>{row.label}</span>
        <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>{row.detail}</span>
      </span>
    ),
  },
  { key: "keep", header: "Kept for", width: "7rem", hideOnMobile: true, cell: (row) => `${row.keepDays} days` },
  { key: "cutoff", header: "Older than", width: "9rem", hideOnMobile: true, cell: (row) => <Timestamp value={row.cutoff} /> },
  {
    key: "count",
    header: "Would remove",
    width: "8rem",
    align: "right",
    cell: (row) => <span className="ac-num">{row.count === null ? "Unavailable" : row.count.toLocaleString("en-IN")}</span>,
  },
  {
    key: "act",
    header: "",
    width: "9rem",
    cell: (row) =>
      row.count ? (
        <ReasonActionButton
          label="Delete…"
          title={`Delete ${row.count.toLocaleString("en-IN")} ${row.label.toLowerCase()} row(s)`}
          detail="Permanent. Only rows past the retention period are removed; the action and its row count are written to the audit trail."
          confirmLabel="Delete permanently"
          tone="danger"
          requireTyped="DELETE"
          fields={{ key: row.key }}
          action={purgeRetentionAction}
        />
      ) : null,
  },
];

/**
 * Owner-only. Counts of what the retention policy would remove. The nightly
 * `sweepRetention` deletes them in bounded chunks from the tick; this page can
 * also clear one category at once, by an explicit owner action with a reason.
 */
export default async function RetentionPage() {
  const ctx = await requireCapability("platform.view");
  if (ctx.level !== "owner") notFound();

  const rows = await retentionDryRun();
  const total = rows.reduce((sum, row) => sum + (row.count ?? 0), 0);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="System"
        title="Data retention"
        description="What the retention policy would remove today. A nightly sweep on the tick deletes these in small chunks; a category can also be cleared now with a reason. Audit trails, payments, ledgers and messages are never in scope."
      />
      <MetricRail
        metrics={[
          { label: "Categories", value: rows.length },
          { label: "Rows past retention", value: total.toLocaleString("en-IN") },
        ]}
      />
      <Section label="Policy, dry run">
        <Ledger
          caption="Retention categories with the number of rows past their retention period"
          columns={COLUMNS}
          rows={rows}
          getRowKey={(row) => row.key}
          getRowState={(row) => (row.count ? "attention" : "idle")}
          empty={{ title: "No policy", detail: "No retention categories are defined." }}
        />
      </Section>
    </AdminShell>
  );
}
