import type { Prisma } from "@prisma/client";

/**
 * What both report lists read: a conversation's Safety section and the queue
 * at `/admin/conversations/reports`.
 *
 * No directive and no `server-only`. The close action (a "use server" file)
 * imports the scope, and the filter bar (a client component) imports the
 * queue's path.
 */

/** The one page that shows every report, whether or not its conversation has a thread. */
export const REPORT_QUEUE_PATH = "/admin/conversations/reports";

/**
 * The reports a conversation's admin page owns.
 *
 * Through the message's own thread, OR through the conversation that thread
 * mirrors. A tutoring message sent before its conversation was mirrored has
 * `threadId` null, and a filter on `threadId` alone accepted the report, told
 * the child the team would review it, and then showed it on no page at all.
 *
 * The page reads with this and the close action guards with it, so the action
 * cannot answer "already closed" for a report the page is showing.
 */
export function reportsInThread(threadId: string) {
  return {
    message: { OR: [{ threadId }, { conversation: { thread: { id: threadId } } }] },
  } satisfies Prisma.MessageReportWhereInput;
}

const PERSON = { select: { firstName: true, lastName: true, username: true } } as const;

/**
 * One report, with what a reviewer needs to decide it.
 *
 * `conversation.thread` is how the queue finds the page for a message older
 * than the mirror; `reporterId` and `senderId` are how it finds a block.
 */
export const REPORT_SELECT = {
  id: true,
  reason: true,
  note: true,
  status: true,
  createdAt: true,
  resolvedAt: true,
  resolution: true,
  reporterId: true,
  reporter: PERSON,
  message: {
    select: {
      id: true,
      body: true,
      kind: true,
      deletedAt: true,
      threadId: true,
      senderId: true,
      sender: PERSON,
      conversation: { select: { thread: { select: { id: true } } } },
    },
  },
} satisfies Prisma.MessageReportSelect;

export type ReportRow = Prisma.MessageReportGetPayload<{ select: typeof REPORT_SELECT }>;

/** The conversation page that shows this report, or null when its conversation was never mirrored. */
export function threadOf(report: ReportRow): string | null {
  return report.message.threadId ?? report.message.conversation?.thread?.id ?? null;
}
