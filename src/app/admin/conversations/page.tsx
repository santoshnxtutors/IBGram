import { THREAD_KINDS, THREAD_KIND_LABELS, SLA_DUE_MINUTES, SLA_BREACH_MINUTES } from "@/lib/threads/types";

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader } from "../_components/AdminPrimitives";
import { can, requireCapability } from "../_lib/access";
import {
  findPeople,
  hasActiveFilter,
  listThreads,
  parseThreadFilters,
  type ThreadRow,
} from "../_lib/threads";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { MetricRail } from "../_ui/page-shell";
import { StatusDot, Timestamp, type DotTone } from "../_ui/marks";
import { ConversationFilters, SlaBadge, ThreadRowActions, SupportThreadOpener } from "./ConversationControls";

export const dynamic = "force-dynamic";
export const metadata = { title: "Conversations | IB Gram Admin" };

/**
 * The admin inbox: every thread in the business.
 *
 * Not `/admin/inbox` — that is the notifications inbox from Phase 1-6 and it
 * is somebody's own escalation list. This is the opposite surface: all of
 * everybody's conversations, filterable, with the three operator actions §5.4
 * asks for. Two different things called "inbox" would have been one href that
 * is a prefix of the other, which breaks the rail's active-item rule.
 *
 * Filters are GET params, like `/admin/leads`: a filtered queue is a URL you
 * can paste into a handover note.
 *
 * Deliberately NOT registered as a `surface-query` surface. That machinery
 * filters one Prisma delegate by its own columns, and three of the five
 * filters this page needs are not columns — participant and city are two
 * relation hops away, and the SLA band is arithmetic over `createdAt`. Wiring
 * them in would have meant teaching the generic filter engine about thread
 * participants to get fewer features than forty lines of `where` give here.
 */

const BASE_PATH = "/admin/conversations";

function statusTone(row: ThreadRow): DotTone {
  if (row.status !== "active") return "idle";
  return row.sla === "breached" ? "danger" : row.sla === "due" ? "warn" : "ok";
}

/** Who is in the thread, as the ops team sees it — observers included. */
function participantSummary(row: ThreadRow): string {
  const current = row.participants.filter((p) => !p.leftAt);
  if (current.length === 0) return "Nobody";
  const named = current.slice(0, 3).map((p) => (p.invisible ? `${p.name} (hidden)` : p.name));
  const rest = current.length - named.length;
  return rest > 0 ? `${named.join(", ")} +${rest}` : named.join(", ");
}

function cities(row: ThreadRow): string {
  const found = [...new Set(row.participants.map((p) => p.city).filter(Boolean))];
  return found.length > 0 ? found.join(", ") : "—";
}

/**
 * Every column declares a width.
 *
 * The Ledger only switches to `table-layout: fixed` when the whole table is
 * budgeted; a partly budgeted one crushes columns to nothing, which shipped
 * once as a button rendering one letter per line.
 */
function columns(mayJoin: boolean): Array<LedgerColumn<ThreadRow>> {
  return [
    {
      key: "subject",
      header: "Conversation",
      width: "22rem",
      primary: true,
      cell: (row) => (
        <span style={{ display: "inline-flex", flexDirection: "column", gap: "2px" }}>
          <span style={{ fontWeight: 600 }}>
            {row.subject ?? THREAD_KIND_LABELS[row.kind as keyof typeof THREAD_KIND_LABELS] ?? row.kind}
          </span>
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            {participantSummary(row)}
          </span>
        </span>
      ),
    },
    {
      key: "kind",
      header: "Kind",
      width: "7rem",
      cell: (row) => THREAD_KIND_LABELS[row.kind as keyof typeof THREAD_KIND_LABELS] ?? row.kind,
    },
    {
      key: "status",
      header: "Status",
      width: "7rem",
      cell: (row) => <StatusDot tone={statusTone(row)} label={row.status} />,
    },
    {
      key: "sla",
      header: "Waiting",
      width: "9rem",
      cell: (row) => <SlaBadge band={row.sla} minutes={row.waitingMinutes} />,
    },
    {
      key: "city",
      header: "City",
      width: "8rem",
      hideOnMobile: true,
      cell: (row) => cities(row),
    },
    {
      key: "messages",
      header: "Messages",
      width: "6rem",
      align: "right",
      hideOnMobile: true,
      cell: (row) => <span className="ac-num">{row.messageCount}</span>,
    },
    {
      key: "lastMessageAt",
      header: "Last message",
      width: "9rem",
      cell: (row) => <Timestamp value={row.lastMessageAt ?? row.createdAt} />,
    },
    {
      key: "act",
      header: "",
      width: "11rem",
      cell: (row) => (
        <ThreadRowActions
          threadId={row.id}
          kind={row.kind}
          status={row.status}
          mayJoin={mayJoin}
          href={`${BASE_PATH}/${row.id}`}
        />
      ),
    },
  ];
}

export default async function AdminConversationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("convos.view");
  const query = await searchParams;

  const filters = parseThreadFilters(query);
  // The people search is a GET param too, so "open a support thread with
  // Priya" is a link and the picker needs no API route of its own.
  const term = typeof query.find === "string" ? query.find : "";
  const [list, mayJoin, found] = await Promise.all([
    listThreads(filters),
    can("convos.send"),
    findPeople(term),
  ]);

  const totalAll = THREAD_KINDS.reduce((sum, kind) => sum + list.byKind[kind], 0);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Conversations"
        title="Conversations"
        description={
          "Every thread in the business. Join a tutoring conversation and both parties see you; " +
          "observe one and they do not, but the read is logged."
        }
      />

      <MetricRail
        metrics={[
          { label: "All threads", value: totalAll, href: BASE_PATH },
          ...THREAD_KINDS.map((kind) => ({
            label: THREAD_KIND_LABELS[kind],
            value: list.byKind[kind],
            href: `${BASE_PATH}?kind=${kind}`,
            active: filters.kind === kind,
          })),
          {
            label: "SLA breached",
            value: list.breached,
            href: `${BASE_PATH}?sla=breached&sort=waiting`,
            active: filters.sla === "breached",
          },
          { label: "Matching filter", value: list.total },
        ]}
      />

      <SupportThreadOpener enabled={mayJoin} basePath={BASE_PATH} term={term} results={found} />

      <Ledger
        caption="Conversations"
        columns={columns(mayJoin)}
        rows={list.rows}
        getRowKey={(row) => row.id}
        getRowHref={(row) => `${BASE_PATH}/${row.id}`}
        getRowState={(row) =>
          row.sla === "breached" ? "danger" : row.sla === "due" ? "attention" : row.status === "active" ? "idle" : "done"
        }
        total={list.total}
        // A missing table degrades to a sentence in place of the table rather
        // than a 500 that takes the whole console with it.
        error={list.error}
        toolbar={<ConversationFilters basePath={BASE_PATH} filters={filters} />}
        // Said out loud rather than left to be noticed. The query takes
        // THREAD_LIMIT rows; a filter matching more than that would otherwise
        // show a truncated table that looks exactly like a complete one.
        banner={
          list.rows.length < list.total ? (
            <p
              style={{
                padding: "8px 12px",
                borderBottom: "1px solid var(--ac-line)",
                background: "var(--ac-surface-2)",
                fontSize: "var(--ac-text-xs)",
                color: "var(--ac-warn)",
              }}
            >
              Showing the first {list.rows.length} of {list.total} matching threads. Narrow by kind,
              city or SLA to see the rest.
            </p>
          ) : null
        }
        empty={{
          title: hasActiveFilter(filters) ? "No conversations match this filter" : "No conversations yet",
          detail: hasActiveFilter(filters)
            ? "Clear a filter above, or widen it — the SLA filters only ever match support threads nobody has answered."
            : `Tutoring threads arrive from the dashboards. A support thread waiting over ${SLA_DUE_MINUTES / 60} hours is due, over ${SLA_BREACH_MINUTES / 60} is breached.`,
        }}
      />
    </AdminShell>
  );
}
