import "server-only";

import { prisma } from "@/lib/db";
import { attendanceSummary, type AttendanceSummary } from "@/lib/student/attendance";
import { loadStudentClasses, type StudentClass } from "@/lib/student/classes-loader";
import type { ParentScopeKey } from "@/lib/student/family";
import {
  canOpen,
  childView,
  isMissingSchema,
  loadChildren,
  loadStudentMoney,
  VIEW_SCOPES,
  type StudentMoney,
  type ViewableChild,
} from "@/lib/student/payments";

/**
 * The /parent portal's read (phase14 item 11): one child at a time, read-only.
 *
 * Every read is keyed to a child the family rules have already granted this
 * viewer (`loadChildren` → `childView`), and each section is read only when
 * the grant carries its scope: classes+attendance, money, chat. A section the
 * grant lacks is `null` — "not shared with you" — never an empty list, which
 * would read as "nothing happened".
 */

export type ParentThread = {
  id: string;
  title: string;
  messages: { id: string; from: string; body: string; at: Date }[];
};

export type ParentPortal =
  | { state: "no-children" }
  | { state: "refused"; children: ViewableChild[] }
  | {
      state: "ready";
      now: number;
      children: ViewableChild[];
      child: ViewableChild;
      allowed: readonly ParentScopeKey[];
      upcoming: StudentClass[] | null;
      notes: StudentClass[] | null;
      attendance: AttendanceSummary | null;
      classesMigrated: boolean;
      money: StudentMoney | null;
      threads: ParentThread[] | null;
    };

const UPCOMING = 10;
const NOTES = 10;

/** Pure: which classes are ahead, and which past ones carry a shared note. */
export function splitClasses(classes: readonly StudentClass[], now: number): { upcoming: StudentClass[]; notes: StudentClass[] } {
  const upcoming = classes
    .filter((row) => row.scheduledAt.getTime() >= now && row.status !== "cancelled" && row.status !== "rescheduled")
    .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime())
    .slice(0, UPCOMING);
  const notes = classes
    .filter((row) => row.scheduledAt.getTime() < now && (row.topicsCovered || row.homework))
    .sort((a, b) => b.scheduledAt.getTime() - a.scheduledAt.getTime())
    .slice(0, NOTES);
  return { upcoming, notes };
}

/** The child's existing tutoring threads, newest first, last few messages each. Read-only. */
async function childThreads(childId: string): Promise<ParentThread[]> {
  try {
    const threads = await prisma.thread.findMany({
      where: { kind: "tutoring", status: "active", participants: { some: { userId: childId, leftAt: null } } },
      orderBy: { lastMessageAt: "desc" },
      take: 5,
      select: {
        id: true,
        subject: true,
        participants: {
          where: { leftAt: null, invisible: false, role: "tutor" },
          take: 1,
          select: { user: { select: { firstName: true, lastName: true } } },
        },
        messages: {
          where: { deletedAt: null },
          orderBy: { createdAt: "desc" },
          take: 5,
          select: { id: true, body: true, createdAt: true, senderId: true, sender: { select: { firstName: true } } },
        },
      },
    });
    return threads.map((thread) => {
      const other = thread.participants[0]?.user;
      return {
        id: thread.id,
        title: thread.subject ?? ([other?.firstName, other?.lastName].filter(Boolean).join(" ") || "Tutor"),
        messages: thread.messages
          .map((message) => ({
            id: message.id,
            from: message.senderId === childId ? "Your child" : (message.sender.firstName ?? "Tutor"),
            body: message.body,
            at: message.createdAt,
          }))
          .reverse(),
      };
    });
  } catch (error) {
    if (isMissingSchema(error)) return [];
    throw error;
  }
}

export async function loadParentPortal(viewerId: string, asked: string | undefined): Promise<ParentPortal> {
  const children = (await loadChildren(viewerId)).filter((child) => child.studentId !== viewerId);
  if (children.length === 0) return { state: "no-children" };

  // Default to the first child; `childView` refuses anything not granted.
  const wanted = asked ?? children[0].studentId;
  const { child, refused } = childView(viewerId, wanted, children, []);
  if (refused || !child) return { state: "refused", children };

  const seesClasses = canOpen(child, VIEW_SCOPES.classes);
  const seesMoney = canOpen(child, VIEW_SCOPES.money);
  const seesChat = canOpen(child, ["chat"]);

  const [classes, money, threads] = await Promise.all([
    seesClasses ? loadStudentClasses(child.studentId) : null,
    seesMoney ? loadStudentMoney(child.studentId) : null,
    seesChat ? childThreads(child.studentId) : null,
  ]);

  const now = classes?.now ?? Date.now();
  const split = classes ? splitClasses(classes.classes, now) : null;

  return {
    state: "ready",
    now,
    children,
    child,
    allowed: child.allowed,
    upcoming: split?.upcoming ?? null,
    notes: split?.notes ?? null,
    attendance: classes ? attendanceSummary(classes.attendance) : null,
    classesMigrated: classes?.migrated ?? false,
    money,
    threads,
  };
}
