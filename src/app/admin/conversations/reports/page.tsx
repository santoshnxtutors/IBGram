import Link from "next/link";

import { prisma } from "@/lib/db";

import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { can, isUnmigratedSchemaError, requireCapability } from "../../_lib/access";
import { recordAccess } from "../../_lib/audit";
import { adminViewer, isPlaceholderUserId } from "../../_lib/threads";
import { Panel, Section } from "../../_ui/page-shell";
import { REPORT_SELECT, threadOf, type ReportRow } from "../message-reports";
import { ReportItem } from "../ReportItem";

export const dynamic = "force-dynamic";
export const metadata = { title: "Safety reports | IB Gram Admin" };

/**
 * Every reported message, in one queue.
 *
 * A conversation's page shows that conversation's reports, and until this page
 * existed that was the only place a report appeared. A chat that was never
 * mirrored into a thread (nothing sent since Phase 7, and the backfill has not
 * reached it) has no page, so a report on it was accepted and then shown to
 * nobody. The conversations list does not flag a thread with an open report
 * either, so even a report that had a page was found only by opening the right
 * thread. A report staff cannot see is the same failure as one never filed.
 *
 * Gated on `convos.view` like every conversation page, because a reader of
 * reports can already read every thread. Closing needs `convos.send`, as it
 * does there.
 */

/** The working set. Past this the page says so rather than looking complete. */
const QUEUE_LIMIT = 200;

/**
 * Closed reports are a record, not work. The last few are shown so a decision
 * can be read back; older ones stay on their conversation's page, and every
 * close is in the audit log.
 */
const CLOSED_SHOWN = 20;

/**
 * Open reports oldest first, the order a queue is worked in, and the most
 * recently closed. A missing table and a failed read each say so; neither may
 * render as an empty queue, which would tell an operator nobody has complained
 * when in fact nobody could look.
 */
async function loadQueue() {
  try {
    const [open, openCount, closed] = await Promise.all([
      prisma.messageReport.findMany({
        where: { status: "open" },
        orderBy: { createdAt: "asc" },
        take: QUEUE_LIMIT,
        select: REPORT_SELECT,
      }),
      prisma.messageReport.count({ where: { status: "open" } }),
      prisma.messageReport.findMany({
        where: { status: { not: "open" } },
        orderBy: { resolvedAt: "desc" },
        take: CLOSED_SHOWN,
        select: REPORT_SELECT,
      }),
    ]);
    const shown = [...open, ...closed];
    // A block is filed with its report but stored between the two people, so it
    // is looked up rather than read off the report. A conversation's page lists
    // its blocks; a chat with no page has only this.
    const blocks =
      shown.length === 0
        ? []
        : await prisma.userBlock.findMany({
            where: {
              blockerId: { in: [...new Set(shown.map((report) => report.reporterId))] },
              blockedId: { in: [...new Set(shown.map((report) => report.message.senderId))] },
            },
            select: { blockerId: true, blockedId: true },
          });
    const blocked = new Set(blocks.map((block) => `${block.blockerId} ${block.blockedId}`));
    return { state: "ready" as const, open, openCount, closed, blocked };
  } catch (caught) {
    if (isUnmigratedSchemaError(caught)) return { state: "missing" as const };
    console.error("[admin] could not load the safety-report queue:", caught);
    return { state: "failed" as const };
  }
}

function ReportList({
  reports,
  blocked,
  mayResolve,
}: {
  reports: ReportRow[];
  blocked: ReadonlySet<string>;
  mayResolve: boolean;
}) {
  return (
    <Panel padded={false}>
      <ul>
        {reports.map((report) => {
          const threadId = threadOf(report);
          return (
            <ReportItem
              key={report.id}
              report={report}
              mayResolve={mayResolve}
              threadId={null}
              blocked={blocked.has(`${report.reporterId} ${report.message.senderId}`)}
              where={
                threadId ? (
                  <Link
                    href={`/admin/conversations/${threadId}#report-${report.id}`}
                    style={{ color: "var(--ac-navy-500)" }}
                  >
                    open the conversation
                  </Link>
                ) : (
                  "this chat has no conversation page yet (it has not been copied into the inbox), so this report shows only here"
                )
              }
            />
          );
        })}
      </ul>
    </Panel>
  );
}

export default async function AdminReportQueuePage() {
  await requireCapability("convos.view");
  const [queue, mayResolve, me] = await Promise.all([loadQueue(), can("convos.send"), adminViewer()]);

  /**
   * This page shows the BODY of every reported message to anyone with
   * `convos.view`, so reading it is a privileged read of private messages —
   * the same as opening a conversation one is not part of, which the thread
   * page logs. Without this the queue was the one place staff could read
   * reported messages and leave no trace in /admin/logs.
   */
  if (queue.state === "ready" && me && queue.open.length + queue.closed.length > 0) {
    await recordAccess({
      kind: "thread.read",
      outcome: "ok",
      userId: isPlaceholderUserId(me.userId) ? null : me.userId,
      meta: {
        surface: "safety-reports",
        staffId: me.staffId,
        actorUsername: me.username,
        reportIds: [...queue.open, ...queue.closed].map((report) => report.id),
      },
    });
  }

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Conversations"
        title="Safety reports"
        description="Every message a student or tutor reported, oldest open report first, including chats that have no conversation page yet."
      />

      <div style={{ marginBottom: "16px" }}>
        <Link href="/admin/conversations" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}>
          ← Back to conversations
        </Link>
      </div>

      {queue.state === "missing" ? (
        <Panel>
          <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            Message reports are not available on this environment yet — the safety migration has not run, so
            nobody here could have reported anything.
          </p>
        </Panel>
      ) : queue.state === "failed" ? (
        <Panel>
          <p role="alert" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" }}>
            Could not load the safety reports. That is not the same as there being none — reload before treating
            the queue as clear.
          </p>
        </Panel>
      ) : (
        <>
          <Section label={`Open · ${queue.openCount}`}>
            {queue.open.length === 0 ? (
              <Panel>
                <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                  No report is waiting for a decision.
                </p>
              </Panel>
            ) : (
              <>
                {queue.open.length < queue.openCount && (
                  <p style={{ marginBottom: "8px", fontSize: "var(--ac-text-xs)", color: "var(--ac-warn)" }}>
                    Showing the oldest {queue.open.length} of {queue.openCount} open reports. Close these to reach
                    the rest.
                  </p>
                )}
                <ReportList reports={queue.open} blocked={queue.blocked} mayResolve={mayResolve} />
              </>
            )}
          </Section>

          {queue.closed.length > 0 && (
            <Section label="Recently closed">
              <ReportList reports={queue.closed} blocked={queue.blocked} mayResolve={mayResolve} />
            </Section>
          )}
        </>
      )}
    </AdminShell>
  );
}
