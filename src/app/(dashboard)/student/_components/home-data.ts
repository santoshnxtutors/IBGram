import type { Booking, DemoRequest } from "@/lib/bookings/api";
import type { StudentProfileView } from "@/lib/student/profile";

/**
 * The four reads behind Home's next class, week, "Needs you" and tutors, and the
 * one function that shapes them. The page runs them on the server, so Home
 * arrives filled in; the client runs the same reads only when the student asks
 * to retry. Both go through `shapeHome`, so the two copies cannot drift.
 * Not "use client" and not server-only: both halves import it.
 */

export type Loaded = {
  bookings: Booking[];
  requests: DemoRequest[];
  profile: StudentProfileView | null;
  unread: number;
  /** The chat thread with each tutor, by the tutor's user id. */
  threads: Map<string, string>;
  /** The newest thread with something unread, so the reply row opens it. */
  unreadThreadId: string | null;
};

export type HomeLoad = { data: Loaded; failed: number };

export const NOTHING: Loaded = { bookings: [], requests: [], profile: null, unread: 0, threads: new Map(), unreadThreadId: null };

type ChatRow = { id: string; unread?: number; other?: { id?: string } | null };

export function chatSummary(rows: ChatRow[]): Pick<Loaded, "unread" | "threads" | "unreadThreadId"> {
  // Each tutor's own thread, so Message beside a tutor opens theirs: the bare
  // inbox opens whichever thread is newest, often another tutor's. The list is
  // newest first, so a tutor with two threads gets the more recent one.
  const threads = new Map<string, string>();
  for (const row of rows) if (row.other?.id && !threads.has(row.other.id)) threads.set(row.other.id, row.id);
  return {
    unread: rows.reduce((sum, row) => sum + (row.unread ?? 0), 0),
    threads,
    unreadThreadId: rows.find((row) => (row.unread ?? 0) > 0)?.id ?? null,
  };
}

/**
 * `allSettled`, not `all`: four independent sources, and the chat count failing
 * must not blank the next class. Each rejection becomes its own empty value.
 */
export function shapeHome([bookings, requests, profile, chat]: [
  PromiseSettledResult<{ bookings: Booking[] }>,
  PromiseSettledResult<{ requests: DemoRequest[] }>,
  PromiseSettledResult<StudentProfileView>,
  PromiseSettledResult<ReturnType<typeof chatSummary>>,
]): HomeLoad {
  return {
    failed: [bookings, requests, profile, chat].filter((r) => r.status === "rejected").length,
    data: {
      // `viewerRole` matters: the same endpoint serves both sides, and without
      // this filter a user who is both would see their tutoring work here.
      bookings: bookings.status === "fulfilled" ? bookings.value.bookings.filter((booking) => booking.viewerRole === "student") : [],
      requests: requests.status === "fulfilled" ? requests.value.requests : [],
      profile: profile.status === "fulfilled" ? profile.value : null,
      unread: chat.status === "fulfilled" ? chat.value.unread : 0,
      threads: chat.status === "fulfilled" ? chat.value.threads : NOTHING.threads,
      unreadThreadId: chat.status === "fulfilled" ? chat.value.unreadThreadId : null,
    },
  };
}
