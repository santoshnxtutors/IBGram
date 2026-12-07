import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { canSeeContactDetails, requireCapability } from "../../_lib/access";
import { maskEmail } from "../../_lib/masking";
import { STATUS_MEANING, STATUS_TONE, isMessageStatus } from "../../_lib/email-centre";
import { loadBroadcast, type BroadcastRecipient } from "../../_lib/threads";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { MetricRail, Panel, Section } from "../../_ui/page-shell";
import { StatusDot, Timestamp } from "../../_ui/marks";

export const dynamic = "force-dynamic";
export const metadata = { title: "Broadcast | IB Gram Admin" };

/**
 * One broadcast: who was sent it, who read it, who acknowledged it.
 *
 * Four separate facts, shown separately. In-app delivery is the
 * `ThreadParticipant` row existing, the email leg is its own `OutboundMessage`
 * row and frequently does not exist, read is `lastReadAt`, acknowledgement is
 * `acknowledgedAt`. Collapsing the last two would make the acknowledgement
 * list — which the plan's "done when" names — report opens as confirmations,
 * and collapsing the first two is what made this page claim delivery for
 * every address a broadcast never emailed.
 */

function columns(options: { reveal: boolean }): Array<LedgerColumn<BroadcastRecipient>> {
  return [
    { key: "name", header: "Recipient", width: "16rem", primary: true, cell: (row) => row.name },
    {
      key: "email",
      header: "Email",
      width: "16rem",
      hideOnMobile: true,
      /**
       * Masked unless the viewer's level includes contact details.
       *
       * This page lists everybody a broadcast reached. Unmasked, opening one
       * sent to five thousand students printed five thousand real addresses
       * into a sortable table — no `pii.reveal`, no `RevealLog` row, no
       * `ExportLog` row. That is a bulk contact-list export dressed as a
       * delivery report, and it is reached by any holder of `broadcast.send`.
       *
       * `/admin/email-log`, three files away, already did this correctly. The
       * inconsistency was inside Phase 7 itself, not a convention this surface
       * had not been told about.
       */
      cell: (row) => (options.reveal ? row.email : maskEmail(row.email)),
    },
    {
      key: "delivered",
      header: "Email leg",
      width: "11rem",
      /**
       * The real per-recipient outcome, not a constant.
       *
       * This cell used to be a hardcoded `tone="ok" label="Yes"` for every
       * row, on the reasoning that the `ThreadParticipant` row existing IS the
       * delivery record. That is true of the IN-APP message and false of the
       * email, which is a separate dispatch through the volume guard — and
       * after a 500-person broadcast it printed 500 claims of delivery,
       * including for the addresses that bounced and the ones the
       * 200-recipient cap never reached.
       *
       * "No email leg" is its own answer and a common one: no rule matches
       * `broadcast.sent`, or this person's notification preferences do not
       * include email. It is not a failure, and it is not delivery either.
       */
      cell: (row) =>
        row.emailStatus ? (
          <span title={isMessageStatus(row.emailStatus) ? STATUS_MEANING[row.emailStatus] : (row.emailDetail ?? undefined)}>
            <StatusDot
              tone={isMessageStatus(row.emailStatus) ? STATUS_TONE[row.emailStatus] : "idle"}
              label={row.emailStatus}
            />
          </span>
        ) : (
          <span title="No OutboundMessage row for this address from this broadcast — no email was attempted for them.">
            <StatusDot tone="idle" label="No email leg" />
          </span>
        ),
    },
    {
      key: "read",
      header: "Read",
      width: "10rem",
      cell: (row) =>
        row.readAt ? <Timestamp value={row.readAt} /> : <StatusDot tone="idle" label="Not opened" />,
    },
    {
      key: "acknowledged",
      header: "Acknowledged",
      width: "10rem",
      cell: (row) =>
        row.acknowledgedAt ? (
          <Timestamp value={row.acknowledgedAt} />
        ) : (
          <StatusDot tone="warn" label="Not yet" />
        ),
    },
  ];
}

export default async function AdminBroadcastDetailPage({
  params,
}: {
  params: Promise<{ broadcastId: string }>;
}) {
  await requireCapability("broadcast.send");
  const { broadcastId } = await params;

  const { detail, error } = await loadBroadcast(broadcastId);
  // Masking is decided by the viewer's level, exactly as /admin/email-log does.
  const reveal = await canSeeContactDetails();

  if (error) {
    return (
      <AdminShell>
        <AdminPageHeader eyebrow="Conversations" title="Broadcast" />
        <AdminEmptyState title="Could not open this broadcast" detail={error} />
      </AdminShell>
    );
  }
  if (!detail) notFound();

  const read = detail.recipients.filter((row) => row.readAt).length;
  const acknowledged = detail.recipients.filter((row) => row.acknowledgedAt).length;
  // Only "sent" counts as emailed. "queued", "suppressed", "throttled" and
  // "dry-run" are all rows where nothing reached a mailbox.
  const emailed = detail.recipients.filter((row) => row.emailStatus === "sent").length;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Conversations"
        title={detail.subject ?? "(no subject)"}
        description={`Sent by ${detail.sentByName}${detail.staffOnly ? " to staff" : ""}`}
      />

      <div style={{ marginBottom: "12px" }}>
        <Link
          href={detail.staffOnly ? "/admin/team-chat" : "/admin/broadcasts"}
          style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}
        >
          ← Back
        </Link>
      </div>

      <MetricRail
        metrics={[
          { label: "Notified in-app", value: detail.recipients.length },
          { label: "Emailed", value: emailed },
          { label: "Read", value: read },
          { label: "Acknowledged", value: acknowledged },
          { label: "Awaiting acknowledgement", value: detail.recipients.length - acknowledged },
        ]}
      />

      <Section label="What was sent">
        <Panel>
          <p style={{ fontSize: "var(--ac-text-sm)", whiteSpace: "pre-wrap", color: "var(--ac-ink)" }}>
            {detail.body}
          </p>
          <p style={{ marginTop: "8px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            <Timestamp value={detail.sentAt} />
          </p>
        </Panel>
      </Section>

      <Ledger
        caption="Recipients"
        columns={columns({ reveal })}
        rows={detail.recipients}
        getRowKey={(row) => row.userId}
        getRowState={(row) => (row.acknowledgedAt ? "done" : row.readAt ? "active" : "idle")}
        empty={{
          title: "No recipients",
          detail: "This broadcast has no participant rows, which means the send did not complete.",
        }}
      />
    </AdminShell>
  );
}
