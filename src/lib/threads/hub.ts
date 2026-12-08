import { prisma } from "@/lib/db";
import { markSeen, presenceOf } from "@/lib/chat/presence";
import { threadsTableReady } from "@/lib/threads/dual-write";
import { encode } from "@/lib/threads/stream";

/**
 * Every open `/api/threads/stream` connection in this process, fed by ONE
 * database poll.
 *
 * Each stream used to run its own query on its own timer — every 3 s for an
 * open thread, every 15 s for the unread badge that every dashboard tab holds
 * on every page. At a few thousand open tabs that was hundreds of statements a
 * second that found nothing, on a pool of a handful of connections. Now one
 * tick asks which threads moved (one probe of the `lastMessageAt` index) and,
 * only when some did, makes one more query for their new messages, which is
 * then fanned out from memory to every stream that wants them. The cost is per
 * process, not per tab, and it works with any number of processes: each polls
 * for its own streams.
 *
 * ## Why it looks back instead of keeping a cursor
 *
 * A message is found by `createdAt >= now - 10 s`, not by a cursor that only
 * moves forward. `createdAt` is stamped when the row is inserted and the row
 * becomes visible when its transaction commits, and those are not the same
 * order: a cursor already past a slow transaction's timestamp never sees it.
 * Looking back over a window, and remembering per stream which ids it has
 * sent, costs a few rows per tick and cannot skip one.
 *
 * ## What it does not carry
 *
 * Read receipts and unsends change a row without moving `lastMessageAt`, so
 * the poll cannot see them. `nudge` tells streams in THIS process to reload;
 * the thread page's slow refresh covers streams held by another process.
 */

const TICK_MS = 2_000;
/** Cloudflare closes a connection idle for 100 s and nginx at 60 s by default. */
const HEARTBEAT_MS = 25_000;
const LOOKBACK_MS = 10_000;
/** A failing poll is retried on a widening gap while the streams stay open. */
const MAX_BACKOFF_MS = 30_000;
/** 8-12 minutes per connection, so streams opened together are not all renewed together. */
const LIFETIME_MS: readonly [number, number] = [8 * 60_000, 12 * 60_000];
/** The browser's reconnect delay after a close, 5-30 s, sent as `retry:`. */
const RETRY_MS: readonly [number, number] = [5_000, 30_000];
/**
 * Every kind somebody can hold a stream open on: tutoring and support on the
 * dashboards, broadcasts their recipients read there, team threads in the
 * admin team chat. Each route decides who may subscribe to which.
 */
const KINDS = ["tutoring", "support", "broadcast", "team"];
/** ponytail: a busier 10 s than this drops threads from a tick; page by lastMessageAt if it is ever reached. */
const MOVED_MAX = 2_000;
const ROWS_MAX = 500;

const ROW = {
  id: true,
  conversationId: true,
  threadId: true,
  senderId: true,
  body: true,
  kind: true,
  attachmentUrl: true,
  attachmentName: true,
  attachmentMime: true,
  attachmentSize: true,
  meta: true,
  replyToId: true,
  createdAt: true,
  readAt: true,
  deletedAt: true,
} as const;

export type StreamTarget = {
  userId: string;
  /**
   * The open thread (`?c=`): a conversation id or a thread id, whichever the
   * page holds. Null is the viewer's own channel, which only rings the badge.
   */
  thread: string | null;
  /** Whose presence an open thread reports. */
  otherId: string | null;
  /** Writes raw SSE text; false once the client has gone. */
  write: (chunk: string) => boolean;
  close: () => void;
};

type Subscriber = StreamTarget & {
  /** Messages older than this predate the stream; the page's own load had them. */
  since: number;
  closeAt: number;
  lastWrite: number;
  presence: string;
  /** Ids already sent, with their timestamps, so the look-back sends each once. */
  seen: Map<string, number>;
};

const subs = new Set<Subscriber>();
let timer: ReturnType<typeof setInterval> | null = null;
let polling = false;
let failures = 0;
let nextPollAt = 0;

const between = ([low, high]: readonly [number, number]) => Math.round(low + Math.random() * (high - low));

function drop(sub: Subscriber) {
  if (!subs.delete(sub)) return;
  if (subs.size === 0 && timer) {
    clearInterval(timer);
    timer = null;
  }
}

function send(sub: Subscriber, chunk: string) {
  if (!subs.has(sub)) return;
  if (sub.write(chunk)) sub.lastWrite = Date.now();
  else drop(sub);
}

function reportPresence(sub: Subscriber) {
  if (!sub.thread || !sub.otherId) return;
  const state = presenceOf(sub.otherId, sub.thread);
  const text = JSON.stringify(state);
  if (text === sub.presence) return;
  sub.presence = text;
  send(sub, encode({ event: "presence", data: state }));
}

/** Starts a stream. Returns the function that ends it. */
export function subscribe(target: StreamTarget): () => void {
  const now = Date.now();
  const sub: Subscriber = {
    ...target,
    since: now - LOOKBACK_MS,
    closeAt: now + between(LIFETIME_MS),
    lastWrite: now,
    presence: "",
    seen: new Map(),
  };
  subs.add(sub);
  // `retry:` rides on the first frame, so even a stream that dies at once comes back on its own random delay.
  send(sub, `retry: ${between(RETRY_MS)}\n${encode({ event: "ready", data: { at: now } })}`);
  if (sub.thread) {
    markSeen(sub.userId, sub.thread);
    reportPresence(sub);
  }
  if (!timer) timer = setInterval(tick, TICK_MS);
  return () => drop(sub);
}

/**
 * Tells the other people looking at a thread to reload it: a read receipt or
 * an unsend, which no new row announces. This process only.
 */
export function nudge(keys: ReadonlyArray<string | null | undefined>, exceptUserId: string): void {
  for (const sub of [...subs]) {
    if (sub.thread && sub.userId !== exceptUserId && keys.includes(sub.thread)) {
      send(sub, encode({ event: "refresh", data: null }));
    }
  }
}

function tick() {
  const now = Date.now();
  for (const sub of [...subs]) {
    if (now >= sub.closeAt) {
      // A clean close, which EventSource reopens by itself after `retry`.
      send(sub, encode({ event: "reconnect", data: { reason: "lifetime" } }));
      drop(sub);
      sub.close();
      continue;
    }
    if (sub.thread) {
      markSeen(sub.userId, sub.thread);
      reportPresence(sub);
    }
    if (now - sub.lastWrite >= HEARTBEAT_MS) send(sub, `: keep-alive ${now}\n\n`);
  }
  if (subs.size > 0 && !polling && now >= nextPollAt) void poll(now);
}

async function poll(now: number) {
  polling = true;
  try {
    await deliver(now);
    failures = 0;
    nextPollAt = 0;
  } catch (error) {
    /**
     * The streams stay open. Closing them sent every tab back through sign-in
     * and a fresh query at the same moment, which is how a blip in the pool
     * became an outage; one retry per backoff for the whole process is not.
     */
    failures += 1;
    nextPollAt = Date.now() + Math.min(MAX_BACKOFF_MS, TICK_MS * 2 ** failures);
    console.error(
      `[threads] stream poll failed (${failures} in a row):`,
      error instanceof Error ? error.message.split("\n")[0] : error,
    );
  } finally {
    polling = false;
  }
}

type Moved = { id: string; conversationId: string | null; people: string[] };
type Row = { id: string; conversationId: string | null; threadId: string | null; senderId: string; createdAt: Date };

async function deliver(now: number) {
  const since = new Date(now - LOOKBACK_MS);
  // Without `Thread` there are no support threads, and conversations are the whole of it.
  const useThreads = await threadsTableReady();

  // 1. Which threads moved. Every write path moves lastMessageAt in the message's own transaction.
  const moved: Moved[] = useThreads
    ? (
        await prisma.thread.findMany({
          where: { kind: { in: KINDS }, lastMessageAt: { gte: since } },
          select: { id: true, conversationId: true, participants: { where: { leftAt: null }, select: { userId: true } } },
          take: MOVED_MAX,
        })
      ).map((t) => ({ id: t.id, conversationId: t.conversationId, people: t.participants.map((p) => p.userId) }))
    : (
        await prisma.conversation.findMany({
          where: { lastMessageAt: { gte: since } },
          select: { id: true, studentId: true, tutorId: true },
          take: MOVED_MAX,
        })
      ).map((c) => ({ id: c.id, conversationId: c.id, people: [c.studentId, c.tutorId] }));
  if (moved.length === 0) return;

  // 2. Only the ones somebody connected here is in, or has open.
  const listeners = [...subs];
  const users = new Set(listeners.map((s) => s.userId));
  const open = new Set(listeners.map((s) => s.thread));
  const wanted = moved.filter(
    (t) => open.has(t.id) || (t.conversationId !== null && open.has(t.conversationId)) || t.people.some((u) => users.has(u)),
  );
  if (wanted.length === 0) return;

  // 3. Their new messages, in one query.
  const ids = wanted.map((t) => t.id);
  const rows = await prisma.message.findMany({
    where: { ...(useThreads ? { threadId: { in: ids } } : { conversationId: { in: ids } }), createdAt: { gte: since } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: ROWS_MAX,
    select: ROW,
  });

  // 4. Fan out from memory.
  const rowsOf = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = (useThreads ? row.threadId : row.conversationId) ?? "";
    const list = rowsOf.get(key);
    if (list) list.push(row);
    else rowsOf.set(key, [row]);
  }
  const byKey = new Map<string, Moved>();
  const byUser = new Map<string, Moved[]>();
  for (const t of wanted) {
    byKey.set(t.id, t);
    if (t.conversationId) byKey.set(t.conversationId, t);
    for (const user of t.people) {
      const list = byUser.get(user);
      if (list) list.push(t);
      else byUser.set(user, [t]);
    }
  }

  const cutoff = Date.now() - 2 * LOOKBACK_MS;
  for (const sub of listeners) {
    for (const [id, at] of sub.seen) if (at < cutoff) sub.seen.delete(id);

    // Someone else's, after this stream began, not sent yet. Marks it sent.
    const fresh = (row: Row) => {
      const at = row.createdAt.getTime();
      if (row.senderId === sub.userId || at < sub.since || sub.seen.has(row.id)) return false;
      sub.seen.set(row.id, at);
      return true;
    };

    // The open thread gets its messages whole.
    const here = sub.thread ? byKey.get(sub.thread) : undefined;
    if (here) {
      for (const row of rowsOf.get(here.id) ?? []) {
        if (fresh(row)) send(sub, encode({ event: "message", data: row }));
      }
    }

    // The viewer's other threads ring once, with nothing of what was said:
    // `message` on the badge's channel, `activity` beside an open thread.
    let rang = false;
    for (const t of byUser.get(sub.userId) ?? []) {
      if (t === here) continue;
      for (const row of rowsOf.get(t.id) ?? []) if (fresh(row)) rang = true;
    }
    if (rang) send(sub, encode({ event: sub.thread ? "activity" : "message", data: null }));
  }
}
