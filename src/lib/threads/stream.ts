/**
 * Pure helpers for `/api/threads/stream` and the thread pages that page through
 * history.
 *
 * They live here rather than in the route because importing `route.ts` pulls
 * in Prisma and the session reader, and none of this needs either. Tested in
 * `__tests__/stream.test.ts`.
 *
 * No `server-only`: nothing here touches the database or the request. Keep it
 * that way — `src/lib/threads/*` is imported by client components.
 */

export type Frame = { event: string; data: unknown; id?: string };

/**
 * One SSE frame.
 *
 * `id:` is the field the browser echoes back in `Last-Event-ID` when it
 * reconnects. Nothing sets it any more: a reconnecting client asks the thread
 * API for what it missed instead, so the stream needs no per-connection query.
 */
export function encode(frame: Frame): string {
  const id = frame.id === undefined ? "" : `id: ${frame.id}\n`;
  return `${id}event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`;
}

/** A position in a thread: a timestamp AND the row that carried it. */
export type Cursor = { at: Date; id: string };

/**
 * "Rows after the cursor", as a Prisma `where` fragment.
 *
 * `createdAt: { gt: at }` alone is wrong. `createdAt` is not unique — two
 * messages written in the same millisecond share it, the cursor advances to
 * that millisecond after the first, and the second is then excluded by `gt`
 * for ever. The id breaks the tie: same millisecond, higher id, still unread.
 *
 * The plain `gte` beside the OR is for the index: Postgres does not derive a
 * range from an OR, and without it the (thread, createdAt) index is walked
 * from one end of the thread instead of starting at the cursor.
 */
export function after(cursor: Cursor): {
  createdAt: { gte: Date };
  OR: [{ createdAt: { gt: Date } }, { createdAt: Date; id: { gt: string } }];
} {
  return {
    createdAt: { gte: cursor.at },
    OR: [{ createdAt: { gt: cursor.at } }, { createdAt: cursor.at, id: { gt: cursor.id } }],
  };
}

/** "Rows before the cursor": `after` the other way round, for loading older messages. */
export function before(cursor: Cursor): {
  createdAt: { lte: Date };
  OR: [{ createdAt: { lt: Date } }, { createdAt: Date; id: { lt: string } }];
} {
  return {
    createdAt: { lte: cursor.at },
    OR: [{ createdAt: { lt: cursor.at } }, { createdAt: cursor.at, id: { lt: cursor.id } }],
  };
}

/**
 * A retry delay: doubling from `baseMs` up to `capMs`, then a random point in
 * the upper half of that.
 *
 * The randomness is the point. After a restart every open tab notices at once,
 * and the same delay for all of them is the same stampede a little later.
 */
export function backoff(attempt: number, baseMs: number, capMs: number, random: () => number = Math.random): number {
  const ceiling = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt));
  return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}

/**
 * The person on the other side of a two-party conversation.
 *
 * Presence is keyed by user AND thread, so asking for the viewer's own id
 * answers "is the viewer here", which is unconditionally yes — the stream
 * stamps that key on every tick.
 */
export function counterpartOf(
  conversation: { studentId: string; tutorId: string },
  viewerId: string,
): string {
  return conversation.studentId === viewerId ? conversation.tutorId : conversation.studentId;
}
