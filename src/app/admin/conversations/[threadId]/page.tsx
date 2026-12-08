import Link from "next/link";
import { notFound } from "next/navigation";

import { prisma } from "@/lib/db";
import { THREAD_KIND_LABELS } from "@/lib/threads/types";

import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { can, isUnmigratedSchemaError, requireCapability } from "../../_lib/access";
import { loadThreadForAdmin, personName } from "../../_lib/threads";
import { Panel, Section } from "../../_ui/page-shell";
import { Timestamp } from "../../_ui/marks";
import { SlaBadge, ThreadRowActions } from "../ConversationControls";
import { REPORT_QUEUE_PATH, REPORT_SELECT, reportsInThread } from "../message-reports";
import { ReportItem } from "../ReportItem";
import { staffReplyRefusal, toPaneMessage } from "../staff-reply";
import { AdminThread, type CannedLibrary } from "./AdminThread";

export const dynamic = "force-dynamic";
export const metadata = { title: "Conversation | IB Gram Admin" };

/**
 * One conversation, read by operations.
 *
 * Opening this page is where the `AccessLog` row is written — see
 * `loadThreadForAdmin`. The read is logged when `isPrivilegedRead()` says the
 * viewer is not a visible party to the thread, which is why a tutor's own
 * thread does not fill the log and an observed one does.
 *
 * The two participant lists are the point of the layout: "who is in it" as
 * operations sees it, beside "what the customer sees". An invisible observer
 * appears in the first and must not appear in the second, and the page shows
 * both so that can be checked by looking rather than by trusting a comment.
 *
 * The transcript is the shared thread UI (`src/components/threads/ThreadView`)
 * the student and tutor dashboards draw, with operations' reply box under it.
 * Whether that box is offered comes from `staffReplyRefusal`, the same rule
 * `replyAsStaffAction` enforces, so the page never offers a send it refuses.
 *
 * The safety section is the report queue for THIS conversation: what was
 * reported, by whom, and what was decided. Reports arrive from the dashboards'
 * per-message Report action. A report on a message older than the thread is
 * found through the conversation the thread mirrors, and is not in the
 * transcript below, which holds only mirrored messages. Every report, including
 * those in a conversation with no thread at all, is also in the queue at
 * /admin/conversations/reports.
 */

const PERSON = { select: { firstName: true, lastName: true, username: true } } as const;

/**
 * The reports on this conversation's messages, and any blocks between the
 * people in it.
 *
 * Read only after `loadThreadForAdmin` has said this viewer may be here. A
 * missing table renders as "not available yet" and any other failure as an
 * error line — never as an empty queue, which would tell an operator nobody
 * has complained when in fact nobody could look.
 */
async function loadSafety(threadId: string, people: string[]) {
  try {
    const [reports, blocks] = await Promise.all([
      prisma.messageReport.findMany({
        where: reportsInThread(threadId),
        orderBy: { createdAt: "asc" },
        take: 100,
        select: REPORT_SELECT,
      }),
      prisma.userBlock.findMany({
        where: { blockerId: { in: people }, blockedId: { in: people } },
        orderBy: { createdAt: "asc" },
        select: { id: true, createdAt: true, blocker: PERSON, blocked: PERSON },
      }),
    ]);
    // Open first, oldest first: the order a queue is worked in. `sort` is
    // stable, so each half keeps the query's own order.
    const ordered = [...reports].sort((a, b) => Number(b.status === "open") - Number(a.status === "open"));
    return { state: "ready" as const, reports: ordered, blocks };
  } catch (caught) {
    if (isUnmigratedSchemaError(caught)) return { state: "missing" as const };
    console.error("[admin] could not load the message reports for a conversation:", caught);
    return { state: "failed" as const };
  }
}

/**
 * The canned replies for the reply box, most used first.
 *
 * A missing table (the Phase 6 migration not run) and a failed read each say
 * so in the box, rather than showing an empty picker as though nobody had
 * written any.
 */
async function loadCanned(): Promise<CannedLibrary> {
  try {
    const replies = await prisma.cannedReply.findMany({
      where: { surface: "threads", enabled: true },
      orderBy: [{ usageCount: "desc" }, { title: "asc" }],
      take: 200,
      select: { id: true, title: true, body: true, tags: true },
    });
    return { state: "ready", replies };
  } catch (caught) {
    if (isUnmigratedSchemaError(caught)) return { state: "missing" };
    console.error("[admin] could not load the canned replies:", caught);
    return { state: "failed" };
  }
}

export default async function AdminConversationPage({
  params,
}: {
  params: Promise<{ threadId: string }>;
}) {
  const ctx = await requireCapability("convos.view");
  const { threadId } = await params;

  const { detail, error } = await loadThreadForAdmin(threadId);

  if (error) {
    return (
      <AdminShell>
        <AdminPageHeader eyebrow="Conversations" title="Conversation" />
        <AdminEmptyState title="Could not open this conversation" detail={error} />
      </AdminShell>
    );
  }

  // 404 for "no such thread" and for "you may not read it" alike — the same
  // convention `requireCapability` uses, so nobody learns a thread exists.
  if (!detail) notFound();

  const { thread, visible, all, messages } = detail;
  const kindLabel = THREAD_KIND_LABELS[thread.kind as keyof typeof THREAD_KIND_LABELS] ?? thread.kind;
  const refusal = staffReplyRefusal(thread, all, {
    kind: "staff",
    userId: ctx.userId,
    staffId: ctx.staffId,
    capabilities: ctx.capabilities,
  });

  const [safety, mayResolve, canned] = await Promise.all([
    loadSafety(thread.id, all.map((person) => person.userId)),
    can("convos.send"),
    refusal === null ? loadCanned() : Promise.resolve<CannedLibrary>({ state: "ready", replies: [] }),
  ]);
  const reported = new Set(safety.state === "ready" ? safety.reports.map((report) => report.message.id) : []);
  const open = safety.state === "ready" ? safety.reports.filter((report) => report.status === "open").length : 0;
  const shown = new Set(messages.map((message) => message.id));
  // A sender with no seat (a broadcast's author has none) is still named on
  // the bubble. `leftAt` keeps them out of the pane's header.
  const seated = new Set(all.map((person) => person.userId));
  const unseated = new Map(
    messages.filter((message) => !seated.has(message.senderId)).map((message) => [message.senderId, message.senderName]),
  );

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Conversations"
        title={thread.subject ?? kindLabel}
        description={`${kindLabel} · ${thread.status} · opened ${thread.createdAt.toISOString().slice(0, 10)}`}
      />

      <div style={{ marginBottom: "16px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px" }}>
        <Link href="/admin/conversations" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}>
          ← Back to conversations
        </Link>
        <SlaBadge band={thread.sla} minutes={thread.waitingMinutes} />
        <ThreadRowActions
          threadId={thread.id}
          kind={thread.kind}
          status={thread.status}
          mayJoin={detail.mayJoin}
          href={`/admin/conversations/${thread.id}`}
        />
      </div>

      {detail.privileged && (
        <Panel className="mb-4">
          <p style={{ fontSize: "var(--ac-text-xs)", color: detail.logged ? "var(--ac-warn)" : "var(--ac-danger)" }}>
            {detail.logged ? (
              <>
                This read was recorded. You are not a visible party to this conversation, so opening
                it wrote an access-log row naming you and the people in it.
              </>
            ) : (
              <>
                This read could NOT be recorded. You are not a visible party to this conversation,
                and the access-log write failed — you are reading it unaccountably. Report this, and
                treat what you see here as if nobody knows you saw it.
              </>
            )}
          </p>
        </Panel>
      )}

      <div style={{ display: "grid", gap: "16px", gridTemplateColumns: "repeat(auto-fit, minmax(18rem, 1fr))" }}>
        <Section label="In this conversation">
          <Panel padded={false}>
            <ul>
              {all.map((person) => (
                <li
                  key={person.id}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "baseline",
                    gap: "8px",
                    padding: "8px 12px",
                    borderTop: "1px solid var(--ac-line)",
                  }}
                >
                  <span style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>{person.name}</span>
                  <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>{person.role}</span>
                  {person.invisible && (
                    <span style={{ fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-warn)" }}>
                      hidden observer
                    </span>
                  )}
                  {person.leftAt && (
                    <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>left</span>
                  )}
                </li>
              ))}
            </ul>
          </Panel>
        </Section>

        <Section label="What the customer sees">
          <Panel>
            {visible.length === 0 ? (
              <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                No customer is in this thread, so there is nobody to show a list to.
              </p>
            ) : (
              <>
                <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
                  {visible.map((person) => person.name).join(", ")}
                </p>
                <p style={{ marginTop: "6px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                  {all.length - visible.length === 0
                    ? "Everybody in this thread is visible to them."
                    : `${all.length - visible.length} participant(s) are hidden from them.`}
                </p>
              </>
            )}
          </Panel>
        </Section>
      </div>

      <Section
        label={safety.state === "ready" ? `Safety · ${open} open` : "Safety"}
        actions={
          <Link href={REPORT_QUEUE_PATH} style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}>
            All safety reports
          </Link>
        }
      >
        {safety.state === "missing" ? (
          <Panel>
            <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              Message reports are not available on this environment yet — the safety migration has not run, so
              nobody here could have reported anything.
            </p>
          </Panel>
        ) : safety.state === "failed" ? (
          <Panel>
            <p role="alert" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" }}>
              Could not load the reports for this conversation. That is not the same as there being none —
              reload before treating it as clean.
            </p>
          </Panel>
        ) : safety.reports.length === 0 && safety.blocks.length === 0 ? (
          <Panel>
            <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              Nobody has reported a message or blocked anyone in this conversation.
            </p>
          </Panel>
        ) : (
          <Panel padded={false}>
            <ul>
              {safety.blocks.map((block) => (
                <li
                  key={block.id}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "baseline",
                    gap: "8px",
                    padding: "8px 12px",
                    borderTop: "1px solid var(--ac-line)",
                  }}
                >
                  <span style={{ fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-warn)" }}>Blocked</span>
                  <span style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
                    {personName(block.blocker)} blocked {personName(block.blocked)}
                  </span>
                  <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                    <Timestamp value={block.createdAt} /> · {personName(block.blocked)} cannot message them and
                    was not told
                  </span>
                </li>
              ))}
              {safety.reports.map((report) => (
                <ReportItem
                  key={report.id}
                  report={report}
                  mayResolve={mayResolve}
                  threadId={thread.id}
                  where={
                    shown.has(report.message.id) ? (
                      <a href={`#msg-${report.message.id}`} style={{ color: "var(--ac-navy-500)" }}>
                        in the transcript
                      </a>
                    ) : report.message.threadId === null ? (
                      "sent before this chat was copied into the inbox, so it is not in the transcript below"
                    ) : null
                  }
                />
              ))}
            </ul>
          </Panel>
        )}
      </Section>

      <Section label={`Messages (${thread.messageCount})`}>
        {thread.messageCount > messages.length && (
          <p style={{ marginBottom: "8px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            Showing the newest {messages.length} of {thread.messageCount} messages.
          </p>
        )}
        <AdminThread
          thread={{
            id: thread.id,
            kind: thread.kind,
            subject: thread.subject,
            status: thread.status,
            permanent: thread.permanent,
            participants: [
              ...all.map((person) => ({
                userId: person.userId,
                role: person.role,
                invisible: person.invisible,
                leftAt: person.leftAt,
                name: person.name,
                avatarUrl: null,
                isSelf: person.userId === ctx.userId,
              })),
              ...[...unseated].map(([userId, name]) => ({
                userId,
                role: "staff",
                invisible: false,
                leftAt: thread.createdAt,
                name,
                avatarUrl: null,
              })),
            ],
            messages: messages.map((message) => toPaneMessage(message, ctx.userId)),
          }}
          viewer={{ userId: ctx.userId, staffId: ctx.staffId, capabilities: [...ctx.capabilities] }}
          refusal={refusal}
          canned={canned}
          flaggedIds={[...reported]}
        />
      </Section>
    </AdminShell>
  );
}
