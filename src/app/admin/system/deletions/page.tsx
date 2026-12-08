import Link from "next/link";

import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { can, canSeeContactDetails, requireCapability } from "../../_lib/access";
import { listRecoverable, type RecoverableTutor } from "../../_lib/account-control";
import { listPendingDeletions, type PendingDeletion } from "../../_lib/account-deletion";
import { maskEmail } from "../../_lib/masking";
import { RevealField } from "../../_ui/RevealField";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { StatusDot, Timestamp } from "../../_ui/marks";
import { MetricRail, Section } from "../../_ui/page-shell";
import { ReasonActionButton } from "../../_ui/ReasonActionButton";
import { cancelScheduledDeletionAction, restoreDeletedTutorAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Pending deletions | IB Gram Admin" };

function columns(mayCancel: boolean, showContact: boolean): Array<LedgerColumn<PendingDeletion>> {
  return [
    {
      key: "who",
      header: "Account",
      width: "16rem",
      primary: true,
      cell: (row) => (
        <span style={{ display: "inline-flex", flexDirection: "column", gap: "2px" }}>
          <span style={{ fontWeight: 600 }}>{row.name}</span>
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", wordBreak: "break-all" }}>
            {/* `row.email` is already masked for this viewer (see the page). */}
            {showContact ? (
              row.email
            ) : (
              <RevealField masked={row.email} subjectType="user" subjectId={row.userId} field="email" label={`${row.name}'s email`} />
            )}
          </span>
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

const RECOVERABLE_COLUMNS: Array<LedgerColumn<RecoverableTutor>> = [
  {
    key: "tutor",
    header: "Tutor",
    width: "16rem",
    primary: true,
    cell: (row) => (
      <span style={{ display: "inline-flex", flexDirection: "column", gap: "2px" }}>
        <Link href={`/admin/tutors/${row.tutorId}`} style={{ fontWeight: 600, color: "var(--ac-navy-500)" }}>
          {row.displayName}
        </Link>
        <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", wordBreak: "break-all" }}>
          Comes back at /tutor-profile/{row.slug}/
        </span>
      </span>
    ),
  },
  { key: "deleted", header: "Deleted", width: "9rem", hideOnMobile: true, cell: (row) => <Timestamp value={row.deletedAt} /> },
  {
    key: "left",
    header: "Restorable until",
    width: "10rem",
    cell: (row) => (
      <span style={{ display: "inline-flex", flexDirection: "column", gap: "2px" }}>
        <Timestamp value={row.lapsesAt} />
        <StatusDot tone={row.daysRemaining <= 3 ? "warn" : "info"} label={`${row.daysRemaining} day${row.daysRemaining === 1 ? "" : "s"} left`} />
      </span>
    ),
  },
  {
    key: "act",
    header: "",
    width: "9rem",
    cell: (row) => (
      <ReasonActionButton
        label="Restore…"
        title={`Restore ${row.displayName}`}
        detail={`Clears the deletion and puts the slug "${row.slug}" back. Visibility returns to exactly what it was before the delete, and any landing pages it took down are republished.`}
        confirmLabel="Restore"
        fields={{ tutorId: row.tutorId }}
        action={restoreDeletedTutorAction}
      />
    ),
  },
];

/**
 * Accounts waiting out a 30-day deletion window: ones their owners asked to
 * delete, ones staff deleted, and recently deleted tutors. The automation tick
 * erases each one when its window ends, through the standard DPDP erase
 * (payments are kept as statutory records), and audits it.
 */
export default async function PendingDeletionsPage() {
  await requireCapability("people.view");
  const now = new Date();
  const [{ rows: found, error }, mayCancel, showContact, mayRestore] = await Promise.all([
    listPendingDeletions(now),
    can("access.manage"),
    canSeeContactDetails(),
    can("tutors.edit"),
  ]);
  // Masked before rendering, so the address is not in the page for anyone who did not reveal it.
  const rows = showContact ? found : found.map((row) => ({ ...row, email: maskEmail(row.email) }));
  // listRecoverable gates on tutors.edit itself, so it is only asked by someone who holds it.
  const recoverable = mayRestore ? await listRecoverable({ now }) : [];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="System"
        title="Pending deletions"
        description="Accounts waiting out their 30 days: people who asked to delete their account, accounts staff deleted, and recently deleted tutors. Each is erased automatically when its 30 days end, unless it is cancelled or restored first."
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
            columns={columns(mayCancel, showContact)}
            rows={rows}
            getRowKey={(row) => row.userId}
            getRowState={(row) => (row.overdue ? "attention" : "idle")}
            empty={{ title: "Nobody is waiting", detail: "No account has a deletion scheduled." }}
          />
        </Section>
      )}
      {mayRestore ? (
        <Section label="Recently deleted tutors">
          <Ledger
            caption="Deleted tutors still inside their 30-day recovery window, soonest to lapse first"
            columns={RECOVERABLE_COLUMNS}
            rows={recoverable}
            getRowKey={(row) => row.tutorId}
            getRowState={(row) => (row.daysRemaining <= 3 ? "attention" : "idle")}
            empty={{ title: "Nothing to restore", detail: "No tutor has been deleted in the last 30 days." }}
          />
        </Section>
      ) : null}
    </AdminShell>
  );
}
