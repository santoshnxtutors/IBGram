import type { NextRequest } from "next/server";

import { AuthUnavailableError, getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { threadsTableReady } from "@/lib/threads/dual-write";
import { subscribe } from "@/lib/threads/hub";
import { counterpartOf } from "@/lib/threads/stream";

/**
 * Live messages, typing and presence over Server-Sent Events.
 *
 * Two channels share this route. `?c=<thread>` streams one open thread's
 * messages and the counterparty's presence, plus an `activity` ring when one
 * of the viewer's other threads moves. No `c` is the viewer's own channel,
 * which the unread badge in both dashboard shells holds open on every page: it
 * says only that a message has landed somewhere, and the badge refetches its
 * own count.
 *
 * This route only authorises and subscribes. The database is read by ONE
 * poller per process for every stream at once — `@/lib/threads/hub` — which
 * also writes the heartbeat, the presence frames and the jittered `retry:`
 * that keeps a restart's reconnects from arriving in the same second.
 *
 * SSE, not WebSockets. The plan says so and the reason is worth keeping
 * written down: this feature needs one direction — server to browser — and
 * SSE gets that over plain HTTP with automatic reconnection built into
 * `EventSource`. A WebSocket would need its own upgrade path through the
 * CloudPanel proxy, its own reconnection logic, and its own heartbeat, to
 * deliver the same thing.
 *
 * ## The nginx problem, which is not hypothetical
 *
 * The CloudPanel proxy in front of this app has stripped a `Connection` header
 * before and silently broke a live feature. Two headers matter:
 *
 *   - `X-Accel-Buffering: no` — nginx buffers proxied responses by default.
 *     With buffering on, every event sits in nginx's buffer until it fills or
 *     the response ends, so the stream "works" in dev and delivers nothing in
 *     production until minutes later, in a burst.
 *   - `Cache-Control: no-cache, no-transform` — `no-transform` additionally
 *     tells any intermediary not to gzip the stream, because a compressing
 *     proxy also buffers.
 *
 * The thread page falls back to polling — backing off — while its stream is
 * down, so a proxy that eats the stream slows chat down rather than stopping
 * it.
 */

export const dynamic = "force-dynamic";

/** What a dashboard user holds. A broadcast is read-only there, but still arrives live. */
const KINDS = ["tutoring", "support", "broadcast"];

/**
 * Is the viewer in this thread, and who is on the other side of it?
 *
 * A conversation id (what the dashboards hold today) or a thread id (a
 * support thread, or every thread once reads come from `Thread`). Null when
 * the viewer is not in it — the same answer as "no such thread".
 */
async function placeIn(userId: string, id: string): Promise<{ otherId: string | null } | null> {
  const convo = await prisma.conversation.findFirst({
    where: { id, OR: [{ studentId: userId }, { tutorId: userId }] },
    select: { studentId: true, tutorId: true },
  });
  // Presence is reported about the COUNTERPARTY: asking about the viewer
  // answers "online" for ever, because the stream stamps that key itself.
  if (convo) return { otherId: counterpartOf(convo, userId) };
  if (!(await threadsTableReady())) return null;

  const seat = await prisma.threadParticipant.findFirst({
    where: { threadId: id, userId, leftAt: null, thread: { kind: { in: KINDS } } },
    select: {
      thread: {
        select: {
          kind: true,
          participants: {
            where: { leftAt: null, invisible: false, role: { in: ["tutor", "student"] }, NOT: { userId } },
            select: { userId: true },
            take: 1,
          },
        },
      },
    },
  });
  if (!seat) return null;
  // Support is a queue, not a person: there is nobody to show as online.
  return { otherId: seat.thread.kind === "tutoring" ? (seat.thread.participants[0]?.userId ?? null) : null };
}

export async function GET(request: NextRequest) {
  let user;
  try {
    user = await getServerUser();
  } catch (error) {
    if (!(error instanceof AuthUnavailableError)) throw error;
    // Not fatal: the client reopens the stream after a jittered delay.
    return Response.json(
      { error: "Live updates are unavailable for a moment." },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }
  if (!user) return Response.json({ error: "Not signed in." }, { status: 401 });

  const thread = request.nextUrl.searchParams.get("c")?.trim() || null;

  /**
   * Authorise BEFORE opening the stream.
   *
   * A stream that opens and then discovers the viewer is not a participant has
   * already told them the thread exists, and closing it afterwards reads to
   * the client as a network problem rather than a refusal.
   */
  let otherId: string | null = null;
  if (thread) {
    let place: { otherId: string | null } | null;
    try {
      place = await placeIn(user.id, thread);
    } catch {
      // The page polls, backing off, until its own retry opens the stream again.
      return Response.json({ error: "Live updates are unavailable for a moment." }, { status: 503 });
    }
    if (!place) return Response.json({ error: "Not found." }, { status: 404 });
    otherId = place.otherId;
  }

  const encoder = new TextEncoder();
  let unsubscribe = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      unsubscribe = subscribe({
        userId: user.id,
        thread,
        otherId,
        write(chunk) {
          try {
            controller.enqueue(encoder.encode(chunk));
            return true;
          } catch {
            // The client went away between the tick and the write.
            return false;
          }
        },
        close() {
          try {
            controller.close();
          } catch {
            /* already closed by the runtime */
          }
        },
      });
      // The browser aborts the request when the tab closes or navigates.
      request.signal.addEventListener("abort", () => unsubscribe());
    },
    cancel() {
      unsubscribe();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      // no-transform additionally stops an intermediary gzipping the stream,
      // because a compressing proxy also buffers.
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // The one that matters behind CloudPanel. Without it nginx buffers the
      // whole response and the stream delivers nothing until it gives up.
      "X-Accel-Buffering": "no",
    },
  });
}
