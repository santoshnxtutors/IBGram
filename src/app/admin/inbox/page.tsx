import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import { myInbox, type InboxNotification } from "../_lib/notifications";
import { MetricRail } from "../_ui/page-shell";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { StatusDot, Timestamp, type DotTone } from "../_ui/marks";
import { InboxRowActions, MarkAllReadBar } from "./InboxActions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Inbox | IB Gram Admin" };

/**
 * Your inbox.
 *
 * The missing third of the SLA rule. A breach already painted the spine orange
 * and already resolved an escalation target, and then the notice had nowhere
 * to land — so a breach escalated to nobody and the only trace was an audit
 * row nobody reads at 2am.
 *
 * Deliberately one person's own notices and nothing else. The query is scoped
 * in `_lib/notifications.ts` to the signed-in staff id, with no parameter that
 * could name another inbox; this page passes no filter of its own.
 */

/** What raised the notice, in words. Keys come from the database. */
const KIND_LABEL: Record<string, string> = {
  "lead.sla_breached": "SLA breach",
  "lead.handover": "Handover",
  "work.assigned": "Work assigned",
  "work.overdue": "Work overdue",
};

const SUBJECT_LABEL: Record<string, string> = {
  Lead: "Lead",
  Job: "Task",
  DemoBooking: "Demo",
};

/**
 * `Object.hasOwn`, because both keys are free-text database columns: a row
 * whose kind is "__proto__" would otherwise read a value off Object.prototype
 * and render "[object Object]" — or worse, a function.
 */
function kindLabel(value: string): string {
  return Object.hasOwn(KIND_LABEL, value) ? KIND_LABEL[value]! : value;
}

function subjectLabel(value: string | null): string {
  if (!value) return "—";
  return Object.hasOwn(SUBJECT_LABEL, value) ? SUBJECT_LABEL[value]! : value;
}

function priorityTone(priority: string): DotTone {
  return priority === "urgent" ? "danger" : "info";
}

/**
 * Every column declares a width.
 *
 * Not optional: the Ledger only switches to `table-layout: fixed` when the
 * whole table is budgeted, and a partially budgeted table crushes columns to
 * nothing — it shipped once with a button rendering one letter per line.
 */
function columns(): Array<LedgerColumn<InboxNotification>> {
  return [
    {
      key: "title",
      header: "Notice",
      width: "26rem",
      primary: true,
      cell: (row) => (
        <span style={{ display: "inline-flex", flexDirection: "column", gap: "2px" }}>
          <span style={{ fontWeight: row.readAt ? 500 : 700 }}>{row.title}</span>
          {row.body && (
            <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>{row.body}</span>
          )}
        </span>
      ),
    },
    {
      key: "kind",
      header: "Raised by",
      width: "10rem",
      cell: (row) => kindLabel(row.kind),
    },
    {
      key: "priority",
      header: "Priority",
      width: "8rem",
      cell: (row) => <StatusDot tone={priorityTone(row.priority)} label={row.priority === "urgent" ? "Urgent" : "Normal"} />,
    },
    {
      key: "subject",
      header: "About",
      width: "8rem",
      cell: (row) => subjectLabel(row.subjectType),
    },
    {
      key: "createdAt",
      header: "Arrived",
      width: "9rem",
      cell: (row) => <Timestamp value={row.createdAt} />,
    },
    {
      key: "act",
      header: "",
      width: "10rem",
      cell: (row) => <InboxRowActions id={row.id} read={Boolean(row.readAt)} />,
    },
  ];
}

export default async function AdminInboxPage() {
  await requireCapability("convos.view");

  const inbox = await myInbox();

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Today"
        title="Inbox"
        description="What was escalated, handed over or left late — addressed to you. Unread first, because an inbox sorted by date is a log."
      />

      <MetricRail
        metrics={[
          { label: "Unread", value: inbox.unread },
          { label: "Showing", value: inbox.rows.length },
        ]}
      />

      <Ledger
        caption="Inbox"
        columns={columns()}
        rows={inbox.rows}
        getRowKey={(row) => row.id}
        // An unread urgent notice is the orange-spine case the SLA rule asks
        // for; a read one keeps its place but stops shouting.
        getRowState={(row) =>
          row.readAt ? "done" : row.priority === "urgent" ? "danger" : "active"
        }
        getRowHref={(row) => row.href ?? undefined}
        // A missing table degrades to a sentence in place of the table.
        error={inbox.error}
        banner={<MarkAllReadBar unread={inbox.unread} total={inbox.rows.length} />}
        empty={{
          title: "Nothing for you",
          detail:
            "Breached leads, handovers and overdue work land here the moment a rule or a colleague raises them.",
        }}
      />
    </AdminShell>
  );
}
