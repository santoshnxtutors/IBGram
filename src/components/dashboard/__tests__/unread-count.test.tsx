import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

import { useUnreadCount } from "../Sidebar";

/**
 * The unread badge's delivery path.
 *
 * §S4 asks for the count to arrive "real-time over SSE, replacing the
 * 60-second poll", done when "messages arrive without a refresh". The poll was
 * the whole mechanism before this, so the things worth pinning are the ones a
 * future tidy-up would quietly undo:
 *
 *   - the subscription is the viewer's channel, NOT a thread's. Adding a `c`
 *     param here looks like a fix (every other caller passes one) and would
 *     scope the global badge to whichever thread happened to be open.
 *   - a frame refetches. If the listener is dropped the stream still connects,
 *     the heartbeat still flows, and nothing at all is broken on screen — the
 *     badge just goes back to moving once a minute, which is invisible in
 *     review and is exactly how this stayed unwired the first time.
 *   - the slow fetch survives. It is the only thing standing between a
 *     buffering proxy and a badge that reads zero for ever.
 *
 * jsdom has no `EventSource`, so one is supplied here. That is also the reason
 * the hook builds its own inside a try/catch: without it, a jsdom render of
 * either shell throws a ReferenceError out of an effect.
 */

type Listener = (event: Event) => void;

class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;

  /** Every stream opened during one test, so a test can assert there is one. */
  static opened: FakeEventSource[] = [];

  readyState: number = FakeEventSource.OPEN;
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(readonly url: string) {
    FakeEventSource.opened.push(this);
  }

  addEventListener(type: string, fn: Listener) {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(fn);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, fn: Listener) {
    this.listeners.get(type)?.delete(fn);
  }

  close() {
    this.readyState = FakeEventSource.CLOSED;
  }

  /** A named SSE frame, shaped the way the browser hands one to a listener. */
  emit(type: string, data: unknown = {}) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(new MessageEvent(type, { data: JSON.stringify(data) }));
    }
  }
}

const BACKSTOP_MS = 60_000;

/** The rows `/api/chat/conversations/` answers with; reassign to move the count. */
let rows: Array<{ unread?: number }> = [];
let fetches = 0;

const stream = () => {
  const live = FakeEventSource.opened[0];
  expect(live, "the hook never opened a stream").toBeDefined();
  return live;
};

beforeEach(() => {
  rows = [];
  fetches = 0;
  FakeEventSource.opened = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", (url: string) => {
    expect(url).toBe("/api/chat/conversations/");
    fetches += 1;
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ conversations: rows }) });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useUnreadCount", () => {
  it("subscribes to the viewer's own channel, with no conversation in the URL", () => {
    // A `c` param would scope the sidebar badge to one thread, so the count
    // would stop moving the moment a different thread received a message —
    // which is the bug this hook exists to not have.
    renderHook(() => useUnreadCount());
    expect(stream().url).toBe("/api/threads/stream/");
    expect(stream().url).not.toContain("c=");
  });

  it("totals the unread across every thread, not just the busiest one", async () => {
    rows = [{ unread: 3 }, { unread: 1 }, {}, { unread: 0 }];
    const { result } = renderHook(() => useUnreadCount());
    // The missing `unread` on the third row is the shape the API returns for a
    // thread that has never been read from; it must count as nothing rather
    // than make the whole sum NaN.
    await waitFor(() => expect(result.current).toBe(4));
  });

  it("moves the count on a stream frame, with no refresh and no poll elapsing", async () => {
    rows = [{ unread: 1 }];
    const { result } = renderHook(() => useUnreadCount());
    await waitFor(() => expect(result.current).toBe(1));

    rows = [{ unread: 1 }, { unread: 2 }];
    act(() => stream().emit("message", { id: "m1" }));

    await waitFor(() => expect(result.current).toBe(3));
  });

  it("treats the first ready as the connection and every later one as a reconnect", async () => {
    rows = [{ unread: 2 }];
    const { result } = renderHook(() => useUnreadCount());
    await waitFor(() => expect(result.current).toBe(2));
    expect(fetches).toBe(1);

    // `ready` arrives immediately on open, where the mount's own fetch has
    // already asked. Refetching on it would double every dashboard page load.
    act(() => stream().emit("ready"));
    expect(fetches).toBe(1);

    // The route closes the stream every ten minutes by design; the `ready` on
    // the way back up is the one frame that has to be acted on, because
    // anything delivered during the gap is only visible in a fresh count.
    rows = [{ unread: 9 }];
    act(() => stream().emit("ready"));
    await waitFor(() => expect(result.current).toBe(9));
  });

  it("keeps the slow fetch running after the server gives up on the stream", async () => {
    vi.useFakeTimers();
    rows = [{ unread: 1 }];
    const { result } = renderHook(() => useUnreadCount());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current).toBe(1);

    // `fallback` is the route's "a query failed" frame. The stream must stay
    // shut — reopening against a database that is refusing connections turns a
    // blip into an outage — but the badge must keep updating anyway.
    act(() => stream().emit("fallback", { reason: "relation does not exist" }));
    expect(stream().readyState).toBe(FakeEventSource.CLOSED);

    rows = [{ unread: 4 }];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BACKSTOP_MS);
    });
    expect(result.current).toBe(4);
  });

  it("rides out a dropped connection instead of spending the session on it", async () => {
    renderHook(() => useUnreadCount());

    // EventSource retries a drop on its own schedule and reports it as `error`
    // with the stream still CONNECTING. Closing here would be final, and one
    // lost packet would cost live updates for the rest of the session.
    stream().readyState = FakeEventSource.CONNECTING;
    act(() => stream().emit("error"));
    expect(stream().readyState).toBe(FakeEventSource.CONNECTING);
  });

  it("stops polling and closes the stream when the shell unmounts", async () => {
    rows = [{ unread: 1 }];
    const { unmount } = renderHook(() => useUnreadCount());
    await waitFor(() => expect(fetches).toBe(1));

    unmount();
    // A stream left open is a held file descriptor and a held Postgres
    // connection, and this database has run out of them before.
    expect(stream().readyState).toBe(FakeEventSource.CLOSED);

    vi.useFakeTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BACKSTOP_MS * 3);
    });
    expect(fetches).toBe(1);
  });
});
