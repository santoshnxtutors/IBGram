import Link from "next/link";

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import { DISPATCH_RECIPIENT_CAP } from "@/lib/notifications/event";

import {
  BROADCAST_USERS,
  listBroadcasts,
  parseAudience,
  resolveAudience,
  type BroadcastRow,
} from "../_lib/threads";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { MetricRail } from "../_ui/page-shell";
import { Timestamp } from "../_ui/marks";
import { BroadcastComposer } from "./BroadcastComposer";

export const dynamic = "force-dynamic";
export const metadata = { title: "Broadcasts | IB Gram Admin" };

/**
 * Broadcasts to customers: a filtered audience, in-app plus email, with
 * per-recipient read and acknowledgement tracking.
 *
 * The audience is a GET param, so the resolved count on screen always belongs
 * to the filter in the URL — a count rendered from client state could drift
 * from the filter the server will re-resolve at send time, and the whole point
 * of showing a number before sending is that it is the number that will
 * actually receive it.
 *
 * Sending goes through `requireConfirmed` with an eight-character reason, the
 * same step-up Phase 5 puts in front of a refund. A broadcast cannot be
 * recalled, so there is nothing weaker that would be honest.
 */

const BASE_PATH = "/admin/broadcasts";

function columns(): Array<LedgerColumn<BroadcastRow>> {
  return [
    {
      key: "subject",
      header: "Subject",
      width: "24rem",
      primary: true,
      cell: (row) => (
        <span style={{ display: "inline-flex", flexDirection: "column", gap: "2px" }}>
          <span style={{ fontWeight: 600 }}>{row.subject ?? "(no subject)"}</span>
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            {row.body.slice(0, 90)}
            {row.body.length > 90 ? "…" : ""}
          </span>
        </span>
      ),
    },
    { key: "recipients", header: "Sent to", width: "7rem", align: "right", cell: (row) => <span className="ac-num">{row.recipients}</span> },
    {
      key: "read",
      header: "Read",
      width: "7rem",
      align: "right",
      cell: (row) => (
        <span className="ac-num">
          {row.read}
          <span style={{ color: "var(--ac-ink-3)" }}>
            {row.recipients > 0 ? ` (${Math.round((row.read / row.recipients) * 100)}%)` : ""}
          </span>
        </span>
      ),
    },
    {
      key: "acknowledged",
      header: "Acknowledged",
      width: "9rem",
      align: "right",
      hideOnMobile: true,
      cell: (row) => <span className="ac-num">{row.acknowledged}</span>,
    },
    { key: "sentAt", header: "Sent", width: "9rem", cell: (row) => <Timestamp value={row.sentAt} /> },
    {
      key: "act",
      header: "",
      width: "7rem",
      cell: (row) => (
        <Link href={`${BASE_PATH}/${row.id}`} style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}>
          Who got it
        </Link>
      ),
    },
  ];
}

export default async function AdminBroadcastsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("broadcast.send");
  const query = await searchParams;

  const audience = parseAudience(query);
  const [resolved, list] = await Promise.all([
    resolveAudience(audience),
    listBroadcasts(BROADCAST_USERS),
  ]);

  const totalSent = list.rows.reduce((sum, row) => sum + row.recipients, 0);
  const totalRead = list.rows.reduce((sum, row) => sum + row.read, 0);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Conversations"
        title="Broadcasts"
        description="One message to a filtered audience, in-app and by email. Recipients cannot reply — a broadcast is an announcement, not a thread."
      />

      <MetricRail
        metrics={[
          { label: "Broadcasts sent", value: list.rows.length },
          { label: "Messages delivered", value: totalSent },
          { label: "Opened", value: totalRead },
          { label: "This audience", value: resolved.error ? "—" : resolved.count },
        ]}
      />

      <BroadcastComposer
        basePath={BASE_PATH}
        audience={audience}
        count={resolved.count}
        sample={resolved.sample}
        audienceError={resolved.error}
        // The email fan-out is resolved inside the request, so it is capped.
        // Passed down as a prop rather than imported by the composer: the
        // composer is a client island and `@/lib/notifications/event` is
        // server code with a Prisma client in it.
        emailCap={DISPATCH_RECIPIENT_CAP}
      />

      <Ledger
        caption="Broadcasts"
        columns={columns()}
        rows={list.rows}
        getRowKey={(row) => row.id}
        getRowHref={(row) => `${BASE_PATH}/${row.id}`}
        error={list.error}
        empty={{
          title: "No broadcasts yet",
          detail: "Pick an audience above, check the count, and send. Every send is on the audit trail with its reason.",
        }}
      />
    </AdminShell>
  );
}
