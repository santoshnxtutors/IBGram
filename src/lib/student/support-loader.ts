import "server-only";

import { isViewingAs } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { EVENTS, isChannel, type Channel } from "@/lib/notifications/types";
import { isMissingSchema } from "@/lib/student/payments";
import {
  STUDENT_POST_REFUSAL_MESSAGES,
  SUPPORT_RESPONSE_WINDOW_HOURS,
  postRefusal,
  redactContact,
  screensContact,
  supportThreadFor,
  visibleThreads,
  type ContactKind,
  type StudentPostRefusal,
  type StudentViewer,
} from "@/lib/student/support";
import { slaBand, unansweredMinutes, visibleParticipants, type SlaBand } from "@/lib/threads/types";

/**
 * The rows behind Messages (studentplan.md §5, Phase S4).
 *
 * Every rule lives in `@/lib/student/support` and `@/lib/threads/types`, which
 * are pure and tested. This file does the two things those cannot: it fetches,
 * and it enforces. Shaped after `./payments.ts` — read its header; the same
 * three rules apply here and are not restated.
 *
 * ## Visibility is enforced twice, on purpose
 *
 * The query already filters to threads the viewer holds a live participant row
 * in, and then `visibleThreads()` is run over the result anyway. That is not
 * belt-and-braces for its own sake: the `where` clause is one `leftAt: null`
 * away from being wrong, and a later `select` change that drops `invisible` or
 * `role` from the participant rows would silently stop the parent rule and the
 * observer rule from being applied at all. Running the tested function over
 * the rows is what makes "a student never sees a thread they are not in" a
 * property of this file rather than of a `where` clause somebody edits.
 *
 * The transcript is read server-side and the composer posts through a server
 * action, so no thread id from a client decides what is returned.
 *
 * ## Why this reads `Thread` directly rather than calling the chat API
 *
 * `/api/chat/*` serves support threads only once `THREADS_READ_SOURCE=thread`
 * is set, and the default is `conversation` — so on this environment the one
 * support thread a student has is in the database, mirrored, SLA-clocked, and
 * invisible to them. A "Message IBGram" button whose replies the student
 * cannot read is a worse version of WhatsApp, not a replacement for it. This
 * reads the rows the thread model already holds; the tutoring chat is left
 * entirely alone and still comes from `DashboardThreads`.
 *
 * ## Parent viewers see nothing, and that is the correct answer today
 *
 * `StudentViewer.permittedThreadIds` is deliberately not set below. It is the
 * set of threads a student has *explicitly* shared with their parent, and
 * there is no row anywhere in the schema that records that: `FamilyMember`
 * says who is a parent and `ConsentRecord` records consent by kind, neither of
 * which is per-thread permission. Deriving the set from "is a parent" is the
 * one thing `support.ts` names as the mistake that makes every thread
 * readable, so nothing is derived and a parent seat reads no threads until the
 * schema can answer the question. See the gap note in the report.
 */

/* -------------------------------------------------------------------------- */
/* Shapes                                                                     */
/* -------------------------------------------------------------------------- */

/** What a server action returns to a client component. */
export type S4Result = { ok: true; message: string } | { ok: false; error: string };

/** The signed-in viewer, as `/api/auth/me` reports them. */
export type SupportViewer = { userId: string; accountType: string | null };

export type SupportMessage = {
  id: string;
  /** Empty when the sender unsent it; `withdrawn` says why. */
  body: string;
  mine: boolean;
  withdrawn: boolean;
  /** A joined/closed line written by the system, not by a person. */
  system: boolean;
  attachmentUrl: string | null;
  attachmentName: string | null;
  createdAt: Date;
};

export type SupportThreadView = {
  id: string;
  subject: string | null;
  openedAt: Date;
  lastMessageAt: Date | null;
  /** Minutes waiting on a first staff reply; null once somebody answered. */
  waitingMinutes: number | null;
  band: SlaBand | null;
  answered: boolean;
  /** Replies that were still unread when this page was opened. */
  arrived: number;
  /** Why the student may not reply, in their words. Null means they may. */
  refusal: string | null;
  messages: SupportMessage[];
};

/** The last support thread operations resolved, so "where did it go" has an answer. */
export type ClosedSupportView = {
  subject: string | null;
  lastMessageAt: Date | null;
  refusal: string;
};

/** A tutoring thread in which contact details were shared. Flagged, never rewritten. */
export type FlaggedThread = {
  id: string;
  withWhom: string;
  kinds: ContactKind[];
};

export type StudentSupport = {
  migrated: boolean;
  support: SupportThreadView | null;
  closedSupport: ClosedSupportView | null;
  /** Visible tutoring threads. Drives the honest empty state, nothing else. */
  tutoringCount: number;
  flagged: FlaggedThread[];
  responseWindowHours: number;
};

export type PreferenceRow = { eventType: string; channels: Channel[] };
export type StudentEvent = { type: string; label: string; group: string; wired: boolean };

export type StudentNotificationSettings = {
  migrated: boolean;
  preferences: PreferenceRow[];
};

/**
 * The events a student can actually be a recipient of.
 *
 * Filtered from the one catalogue rather than typed out here, so an event
 * added for students appears on this page without a second list to remember.
 * `wired` is carried through because a switch for an event nothing raises must
 * say so — see `EventDefinition.wired`.
 */
export const STUDENT_EVENTS: StudentEvent[] = EVENTS.filter((event) =>
  event.audiences.includes("student"),
).map((event) => ({
  type: event.type,
  label: event.label,
  group: event.group,
  wired: event.wired === true,
}));

/* -------------------------------------------------------------------------- */
/* Loader                                                                     */
/* -------------------------------------------------------------------------- */

const EMPTY: StudentSupport = {
  migrated: false,
  support: null,
  closedSupport: null,
  tutoringCount: 0,
  flagged: [],
  responseWindowHours: SUPPORT_RESPONSE_WINDOW_HOURS,
};

/** `team` and `broadcast` are staff surfaces and are not read here. */
const USER_KINDS = ["tutoring", "support"];

/** Threads in the inbox. A student with more than this has a support problem, not a paging problem. */
const THREAD_CAP = 60;
/** Messages shown in the support transcript, newest end kept. */
const SUPPORT_MESSAGE_CAP = 100;
/** Messages scanned for contact details across all tutoring threads. */
const SCAN_CAP = 200;

const PARTICIPANTS = {
  select: {
    userId: true,
    role: true,
    invisible: true,
    leftAt: true,
    user: { select: { firstName: true, lastName: true } },
  },
} as const;

type ThreadRow = {
  id: string;
  kind: string;
  subject: string | null;
  status: string;
  createdAt: Date;
  lastMessageAt: Date | null;
  firstStaffReplyAt: Date | null;
  participants: {
    userId: string;
    role: string;
    invisible: boolean;
    leftAt: Date | null;
    user: { firstName: string | null; lastName: string | null };
  }[];
};

/**
 * The viewer, as the rules want them.
 *
 * `accountType` is null on older and some Google sign-ups, and the student
 * layout deliberately leaves those accounts here rather than bouncing them, so
 * anything that is not explicitly a tutor is read as a student posture — the
 * same mapping `/api/threads/support` makes. It is not a privilege: the SEAT
 * decides what is visible, and a viewer with no seat sees nothing whatever
 * their session claims.
 */
function postureOf(user: SupportViewer): StudentViewer {
  return { userId: user.userId, role: user.accountType === "tutor" ? "tutor" : "student" };
}

function refusalText(refusal: StudentPostRefusal | null): string | null {
  return refusal ? STUDENT_POST_REFUSAL_MESSAGES[refusal] : null;
}

/**
 * The other party's name, or a generic noun.
 *
 * Never their email. `displayName()` in the chat falls back to one, which is
 * right in a thread the student is already reading and wrong in a safety
 * notice listing their conversations — a notice is not a reason to show an
 * address the student has not been given.
 */
function counterparty(thread: ThreadRow, userId: string): string {
  const others = visibleParticipants(thread.participants, { kind: "user", userId }).filter(
    (row) => row.userId !== userId,
  );
  const other = others.find((row) => row.role === "tutor") ?? others[0];
  const name = [other?.user.firstName, other?.user.lastName].filter(Boolean).join(" ").trim();
  return name || "your tutor";
}

/**
 * Which tutoring threads contain a phone number or an email address.
 *
 * One bounded query over the viewer's own tutoring threads, then
 * `redactContact` per body. Flagged and counted — never rewritten, and the
 * message is not altered on the way to the screen, because if a tutoring
 * relationship did move off the platform the exact text is the only thing
 * operations can act on.
 *
 * `screensContact` decides which threads are in scope, so the support thread
 * is excluded: a student giving operations a number to call back on is the one
 * case that is always fine, and flagging it is how a safety queue becomes
 * noise nobody reads.
 *
 * ponytail: the newest `SCAN_CAP` messages across all of the viewer's tutoring
 * threads, not every message in each. A number swapped three hundred messages
 * ago stops being flagged here — the student-facing notice is a disclosure,
 * and the authoritative sweep belongs in the operations queue over the whole
 * table. If this has to cover full history, it becomes a stored flag written
 * at send time, not a bigger `take`.
 */
async function scanForContact(threads: ThreadRow[], userId: string): Promise<FlaggedThread[]> {
  if (threads.length === 0) return [];

  const messages = await prisma.message.findMany({
    where: { threadId: { in: threads.map((thread) => thread.id) }, deletedAt: null },
    orderBy: { createdAt: "desc" },
    take: SCAN_CAP,
    select: { threadId: true, body: true },
  });

  const kinds = new Map<string, Set<ContactKind>>();
  for (const message of messages) {
    if (!message.threadId) continue;
    for (const flag of redactContact(message.body)) {
      const found = kinds.get(message.threadId) ?? new Set<ContactKind>();
      found.add(flag.kind);
      kinds.set(message.threadId, found);
    }
  }

  const flagged: FlaggedThread[] = [];
  for (const thread of threads) {
    const found = kinds.get(thread.id);
    if (!found) continue;
    flagged.push({ id: thread.id, withWhom: counterparty(thread, userId), kinds: [...found] });
  }
  return flagged;
}

/**
 * The support transcript, and the unread count it clears.
 *
 * Counted before it is cleared, in that order, for the reason
 * `getThreadForUser` captures `firstUnreadId` first: afterwards nothing is
 * unread and the page could never say a reply had arrived.
 *
 * Clearing on read is a write on a GET, which is unusual and deliberate. This
 * page is the only surface that renders these messages — the chat list cannot
 * see support threads until the read flip — so if it does not clear them they
 * stay unread for ever, and the badge the chat will eventually show would
 * count replies the student read weeks ago. A number that is quietly wrong is
 * the failure here, not the extra statement.
 */
async function readTranscript(threadId: string, userId: string) {
  const [arrived, rows] = await Promise.all([
    prisma.message.count({ where: { threadId, readAt: null, NOT: { senderId: userId } } }),
    prisma.message.findMany({
      where: { threadId },
      // Newest first and then reversed: `asc` with a `take` returns the OLDEST
      // hundred, which on a long thread hides the reply the student came for.
      orderBy: { createdAt: "desc" },
      take: SUPPORT_MESSAGE_CAP,
      select: {
        id: true,
        senderId: true,
        body: true,
        kind: true,
        attachmentUrl: true,
        attachmentName: true,
        deletedAt: true,
        createdAt: true,
      },
    }),
  ]);

  // Not while staff view the dashboard as this student: the replies stay unread until they read them.
  if (arrived > 0 && !(await isViewingAs())) {
    await prisma.message.updateMany({
      where: { threadId, readAt: null, NOT: { senderId: userId } },
      data: { readAt: new Date() },
    });
  }

  const messages: SupportMessage[] = rows.reverse().map((row) => ({
    id: row.id,
    body: row.deletedAt ? "" : row.body,
    mine: row.senderId === userId,
    withdrawn: Boolean(row.deletedAt),
    system: row.kind === "system",
    attachmentUrl: row.deletedAt ? null : row.attachmentUrl,
    attachmentName: row.deletedAt ? null : row.attachmentName,
    createdAt: row.createdAt,
  }));

  return { arrived, messages };
}

/**
 * Everything the Messages page reads from `Thread`.
 *
 * `now` is a parameter so the SLA figure on screen is the page's clock and not
 * a second one ticking inside a component.
 */
export async function loadStudentSupport(
  user: SupportViewer,
  now: Date,
): Promise<StudentSupport> {
  if (!user?.userId) return EMPTY;
  const viewer = postureOf(user);

  try {
    const rows: ThreadRow[] = await prisma.thread.findMany({
      where: {
        kind: { in: USER_KINDS },
        // `leftAt: null` is authorisation, not tidiness: somebody who left
        // must not be able to reopen the transcript by keeping the URL.
        participants: { some: { userId: viewer.userId, leftAt: null } },
      },
      orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
      take: THREAD_CAP,
      select: {
        id: true,
        kind: true,
        subject: true,
        status: true,
        createdAt: true,
        lastMessageAt: true,
        firstStaffReplyAt: true,
        participants: PARTICIPANTS,
      },
    });

    const visible = visibleThreads(rows, viewer);
    const support = supportThreadFor(viewer.userId, visible);
    const tutoring = visible.filter((thread) => screensContact(thread));

    /**
     * The resolved thread, found in the unfiltered rows on purpose.
     *
     * `visibleThreads` drops a closed thread because `Thread.status` says
     * closed hides it, and `supportThreadFor` drops it again because a student
     * must not reopen last month's resolved case by typing in it. Both are
     * right, and together they make a thread the student remembers writing
     * vanish without a word. So the most recent one is named — its title and
     * when it last moved, no transcript — with the shared refusal string
     * saying why it cannot be replied to.
     */
    const closedRow =
      rows.find(
        (thread) =>
          thread.kind === "support" &&
          thread.status === "closed" &&
          thread.participants.some(
            (row) =>
              row.userId === viewer.userId &&
              row.role === "student" &&
              !row.leftAt &&
              !row.invisible,
          ),
      ) ?? null;
    const closedRefusal = closedRow ? refusalText(postRefusal(closedRow, viewer)) : null;

    const [flagged, transcript] = await Promise.all([
      scanForContact(tutoring, viewer.userId),
      support ? readTranscript(support.id, viewer.userId) : null,
    ]);

    const waitingMinutes = support ? unansweredMinutes(support, now) : null;

    return {
      migrated: true,
      support:
        support && transcript
          ? {
              id: support.id,
              subject: support.subject,
              openedAt: support.createdAt,
              lastMessageAt: support.lastMessageAt,
              waitingMinutes,
              band: slaBand(waitingMinutes),
              answered: support.firstStaffReplyAt !== null,
              arrived: transcript.arrived,
              // Computed, not assumed. `supportThreadFor` only returns an
              // active thread the student holds a live seat in, so this is
              // null today — and it is here because the composer must be
              // disabled WITH A REASON if that ever stops being true.
              refusal: refusalText(postRefusal(support, viewer)),
              messages: transcript.messages,
            }
          : null,
      closedSupport:
        closedRow && closedRefusal
          ? {
              subject: closedRow.subject,
              lastMessageAt: closedRow.lastMessageAt,
              refusal: closedRefusal,
            }
          : null,
      tutoringCount: tutoring.length,
      flagged,
      responseWindowHours: SUPPORT_RESPONSE_WINDOW_HOURS,
    };
  } catch (error) {
    if (isMissingSchema(error)) return EMPTY;
    throw error;
  }
}

/**
 * What this student has chosen to be told about, and where.
 *
 * A separate loader with its own guard rather than a third branch of the one
 * above: `Thread` and `NotificationPreference` are different tables and either
 * can be the one that is missing. Folded together, an unmigrated `Thread`
 * would hide the email settings — which work perfectly well without it.
 *
 * An absent row means "follow the platform rule" and a present row with no
 * channels means a deliberate opt-out. The two are NOT the same, which is why
 * nothing here invents a default set for an event the student has never
 * touched.
 */
export async function loadStudentNotificationSettings(
  userId: string,
): Promise<StudentNotificationSettings> {
  if (!userId) return { migrated: false, preferences: [] };

  try {
    const rows = await prisma.notificationPreference.findMany({
      where: { userId, eventType: { in: STUDENT_EVENTS.map((event) => event.type) } },
      select: { eventType: true, channels: true },
    });

    return {
      migrated: true,
      preferences: rows.map((row) => ({
        eventType: row.eventType,
        // A channel this build has never heard of is dropped rather than
        // rendered as a switch with no label.
        channels: row.channels.filter(isChannel),
      })),
    };
  } catch (error) {
    if (isMissingSchema(error)) return { migrated: false, preferences: [] };
    throw error;
  }
}
