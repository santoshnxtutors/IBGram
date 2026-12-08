"use client";

/**
 * Only the unread-count hook lives here now. The file is named for the first
 * dashboard's sidebar, which was deleted with the legacy shell that rendered
 * it; both live shells and the hook's test import from this path, so moving
 * the hook means moving those three imports with it.
 */

import { useEffect, useState } from "react";

import { useViewingAs } from "@/components/dashboard/ViewingAs";
import { backoff } from "@/lib/threads/stream";

/** A stream refused outright (signed out, server busy) is reopened after 30 s, doubling to 5 minutes. */
const REOPEN_BASE_MS = 30_000;
const REOPEN_MAX_MS = 300_000;

/**
 * How often the backstop fetch runs.
 *
 * The stream is the delivery path; this is the floor under it, not the primary
 * route to the count. A buffering proxy can swallow an SSE response whole —
 * that has happened on this platform before — and a badge that then never
 * moves reads as "nobody has messaged me" rather than as a broken stream.
 *
 * It is skipped while the tab is hidden. A background tab's count is wanted
 * the moment it is focused, which `visibilitychange` covers, and this database
 * has exhausted its 100 connections once already on work nobody was waiting
 * for.
 *
 * It is also skipped while the stream is live: OPEN, and a `ready` frame has
 * come through it. OPEN alone is not proof — a proxy that passes the headers
 * and buffers the body leaves the stream OPEN with nothing arriving, which is
 * the case this backstop exists for — but a frame that arrived is.
 */
const UNREAD_BACKSTOP_MS = 60_000;

/**
 * Fired on `window` once a thread has been marked read on this page.
 *
 * Reading sends nothing down the stream — its frames are new messages only —
 * so while the stream is live (and the backstop therefore skipped) the badge
 * would keep counting what the reader has just read until the next frame.
 */
export const UNREAD_CHANGED_EVENT = "ibgram_unread_changed";

/**
 * Total unread messages, for the Messages badge in both shells.
 *
 * Live over SSE (studentplan.md §S4: "real-time over SSE, replacing the
 * 60-second poll"), with one slow fetch underneath it rather than in front.
 * The number itself comes from `/api/chat/unread/`, which counts the threads
 * `/api/chat/conversations/` lists without drawing them; the stream only says
 * *when* to ask.
 *
 * The subscription carries no `c` param, so it is the viewer's own channel
 * rather than one open thread. `components/threads/DashboardThreads.tsx` owns
 * the per-thread subscription and this must not duplicate it: one stream per
 * tab, whatever is on screen. Opening one per conversation to count them would
 * put a database-polling stream per thread per tab against those same 100
 * connections.
 *
 * Live: the stream route emits a `message` frame on this channel (no `c`)
 * whenever a thread the viewer is in gets a new message, so the badge moves the
 * moment one lands. The 60-second refresh below is a backstop for a stream
 * that has dropped, not the mechanism.
 */
export function useUnreadCount() {
  const [unread, setUnread] = useState(0);
  // Under view-as the count and the stream would be the staff member's own.
  const viewing = useViewingAs();
  useEffect(() => {
    if (viewing) return;
    let active = true;
    const load = () =>
      fetch("/api/chat/unread/", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((body) => {
          if (!active || typeof body?.unread !== "number") return;
          setUnread(body.unread);
        })
        .catch(() => {});

    const refresh = () => {
      if (!document.hidden) void load();
    };

    load();

    let source: EventSource | null = null;
    let reopen: ReturnType<typeof setTimeout> | undefined;
    let refused = 0;
    // The first `ready` is the hook's first connection, which the `load()`
    // above has already covered. Every later one — on this stream or on one
    // opened after a refusal — is a reconnect, and anything that arrived during
    // the gap is only visible in a fresh count.
    let opened = false;
    // A frame has come through the current stream since it last failed.
    let streaming = false;

    const connect = () => {
      let live: EventSource;
      try {
        live = new EventSource("/api/threads/stream/");
      } catch {
        // No EventSource in this environment. The backstop is then the whole
        // feature, which is why it is an interval and not a one-shot.
        return;
      }
      source = live;

      live.addEventListener("ready", () => {
        if (opened) refresh();
        opened = true;
        refused = 0;
        streaming = true;
      });

      live.addEventListener("message", refresh);

      // Sent by servers from before the shared poller, when a query failed:
      // this one stays shut and the backstop carries the count.
      live.addEventListener("fallback", () => {
        streaming = false;
        live.close();
      });

      // `reconnect` is deliberately NOT handled. The route sends it and then
      // closes cleanly every 8-12 minutes, and a clean close is precisely what
      // `EventSource` reopens by itself, after the jittered `retry:` the route
      // sent. Closing here would end live updates for the rest of the session.

      live.addEventListener("error", () => {
        // Down, for however long: the backstop carries the count until the
        // next `ready` proves frames are arriving again.
        streaming = false;
        // A drop (still CONNECTING) is retried by EventSource itself. A refusal
        // — a 401 after logout, a 503 while the server is busy — is final for
        // this object, so a new one is opened later, on a jittered backoff so
        // a busy server is not answered by every tab at once.
        if (live.readyState !== EventSource.CLOSED || !active) return;
        clearTimeout(reopen);
        reopen = setTimeout(connect, backoff(refused++, REOPEN_BASE_MS, REOPEN_MAX_MS));
      });
    };
    connect();

    const timer = setInterval(() => {
      if (streaming && source?.readyState === EventSource.OPEN) return;
      refresh();
    }, UNREAD_BACKSTOP_MS);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener(UNREAD_CHANGED_EVENT, refresh);

    return () => {
      active = false;
      clearInterval(timer);
      clearTimeout(reopen);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener(UNREAD_CHANGED_EVENT, refresh);
      source?.close();
    };
  }, [viewing]);
  return unread;
}
