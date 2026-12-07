import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { can, requireCapability } from "../../_lib/access";
import { listPendingDeletions, type PendingDeletion } from "../../_lib/account-deletion";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { StatusDot, Timestamp } from "../../_ui/marks";
import { MetricRail, Section } from "../../_ui/page-shell";
import { ReasonActionButton } from "../../_ui/ReasonActionButton";
import { cancelScheduledDeletionAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Pending deletions | IB Gram Admin" };

function columns(mayCancel: boolean): Array<LedgerColumn<PendingDeletion>> {
  return [
    {
      key: "who",
      header: "Account",
      width: "16rem",
      primary: true,
      cell: (row) => (
        <span style={{ display: "inline-flex", flexDirection: "column", gap: "2px" }}>
          <span style={{ fontWeight: 600 }}>{row.name}</span>
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", wordBreak: "break-all" }}>{row.email}</span>
        </span>
      ),
    },
    { key: "kind", header: "Type", width: "6rem", hideOnMobile: true, cell: (row) => (row.kind === "tutor" ? "Tutor" : "Student") },
    {
      key: "requested",
      header: "Asked",
      width: "9rem",
      hideOnMobile: true,
      cell: (row) => (row.requestedAt ? <Timestamp value={row.requestedAt} /> : "—"),
    },
    {
      key: "scheduled",
      header: "Erased on",
      width: "10rem",
      cell: (row) => (
        <span style={{ display: "inline-flex", flexDirection: "column", gap: "2px" }}>
          <Timestamp value={row.scheduledFor} />
          {row.overdue ? <StatusDot tone="warn" label="Due: next scheduler run" /> : null}
        </span>
      ),
    },
    {
      key: "act",
      header: "",
      width: "10rem",
      cell: (row) =>
        mayCancel ? (
          <ReasonActionButton
            label="Cancel deletion…"
            title={`Keep ${row.name}'s account`}
            detail="Clears the scheduled deletion. The person keeps their account and can sign in as normal. They are not emailed by this."
            confirmLabel="Keep the account"
            fields={{ userId: row.userId }}
            action={cancelScheduledDeletionAction}
          />
        ) : null,
    },
  ];
}

/**
 * Accounts their owners asked to delete, waiting out the 30-day window. The
 * automation tick erases each one on its date through the standard DPDP erase
 * (payments are kept as statutory records), and audits it.
 */
export default async function PendingDeletionsPage() {
  await requireCapability("people.view");
  const [{ rows, error }, mayCancel] = await Promise.all([listPendingDeletions(), can("access.manage")]);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="System"
        title="Pending deletions"
        description="Students and tutors who asked to delete their account. Each is erased automatically when its 30 days end, unless the person signs in and cancels, or you cancel it here."
      />
      <MetricRail
        metrics={[
          { label: "Waiting", value: rows.length },
          { label: "Due now", value: rows.filter((row) => row.overdue).length },
          { label: "Tutors", value: rows.filter((row) => row.kind === "tutor").length },
        ]}
      />
      {error ? (
        <AdminEmptyState title="Pending deletions unavailable" detail={error} />
      ) : (
        <Section label="Scheduled for erasure">
          <Ledger
            caption="Accounts scheduled for deletion, soonest first"
            columns={columns(mayCancel)}
            rows={rows}
            getRowKey={(row) => row.userId}
            getRowState={(row) => (row.overdue ? "attention" : "idle")}
            empty={{ title: "Nobody is waiting", detail: "No account has a deletion scheduled." }}
          />
        </Section>
      )}
    </AdminShell>
  );
}
