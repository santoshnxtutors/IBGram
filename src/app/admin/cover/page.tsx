import Link from "next/link";

import { GIVE_BACK_DAYS } from "@/lib/work/queue";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import { reachApplies } from "../_lib/scope";
import { coverSnapshot, type CoverRow } from "../_lib/work";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { MetricRail } from "../_ui/page-shell";
import { StatusDot } from "../_ui/marks";
import { CoverControls } from "../work/WorkControls";

export const dynamic = "force-dynamic";
export const metadata = { title: "Cover & handover | IB Gram Admin" };

/**
 * Cover — spec bullet 7.
 *
 * "Move all work to…" moves somebody's whole open queue, leads AND work items,
 * onto a colleague and stamps a return date seven days out. It is cover, not a
 * transfer, and the difference is the only thing that matters here: without the
 * return date the person who took a week off comes back to an empty desk and
 * their colleague works two queues until somebody notices, which nobody does,
 * because an owned lead never shows up as unassigned.
 *
 * Gated on `people.edit` like the Problems queue: deciding whose work somebody
 * else does is a management act, and this one write moves an entire queue.
 */

const COLUMNS: Array<LedgerColumn<CoverRow>> = [
  { key: "label", header: "Person", width: "16rem", primary: true, cell: (row) => row.label },
  {
    key: "status",
    header: "Account",
    width: "9rem",
    cell: (row) => <StatusDot tone={row.status === "active" ? "ok" : "idle"} label={row.status} />,
  },
  { key: "openLeads", header: "Open leads", width: "9rem", align: "right", cell: (row) => row.openLeads },
  { key: "openWork", header: "Open work", width: "9rem", align: "right", cell: (row) => row.openWork },
  {
    key: "covering",
    header: "Holding for others",
    width: "11rem",
    align: "right",
    cell: (row) =>
      row.covering > 0 ? (
        <span style={{ color: "var(--ac-orange-500)", fontWeight: 600 }}>{row.covering}</span>
      ) : (
        "0"
      ),
  },
];

export default async function AdminCoverPage() {
  const viewer = await requireCapability("people.edit");
  const now = new Date();

  const { rows, dueBack, error } = await coverSnapshot(viewer, now);

  const totalCovering = rows.reduce((sum, row) => sum + row.covering, 0);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Demand"
        title="Cover & handover"
        description={`Move one person's whole open queue — leads and work items together — onto a colleague for ${GIVE_BACK_DAYS} days. It comes back on its own; nobody has to remember.`}
        actions={
          <Link
            href="/admin/work"
            style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-navy-500)" }}
          >
            My work today
          </Link>
        }
      />

      <MetricRail
        metrics={[
          { label: "Out on cover", value: totalCovering },
          { label: "Past their return date", value: dueBack },
          { label: "Active people", value: rows.length },
        ]}
      />

      {error ? (
        <AdminEmptyState title="Cover desk unavailable" detail={error} />
      ) : (
        <>
          <CoverControls people={rows} dueBack={dueBack} canReturnAll={!reachApplies(viewer, "work")} />
          <Ledger
            caption="Who holds what"
            columns={COLUMNS}
            rows={rows}
            getRowKey={(row) => row.id}
            getRowLabel={(row) => row.label}
            getRowState={(row) => (row.covering > 0 ? "attention" : "idle")}
            empty={{
              title: "No active staff",
              detail: "Cover needs at least two active people. Add somebody under People & access first.",
            }}
          />
        </>
      )}
    </AdminShell>
  );
}
