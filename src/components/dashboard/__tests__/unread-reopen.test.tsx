import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useUnreadCount } from "../Sidebar";

/**
 * The unread badge after its stream is refused.
 *
 * A refusal — a 401 during a deploy's auth hiccup, a 503 while the server is
 * busy — is final for an `EventSource`: it closes and never retries. The badge
 * then sat on its one-minute backstop for the rest of the session. It now
 * opens a new stream later, on a jittered backoff, so a busy server is not
 * answered by every open tab in the same second. A plain drop is still left
 * to `EventSource`, which retries on the route's own jittered `retry:`.
 */

type Listener = (event: Event) => void;

class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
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

  close() {
    this.readyState = FakeEventSource.CLOSED;
  }

  emit(type: string) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(new MessageEvent(type, { data: "{}" }));
  }
}

beforeEach(() => {
  FakeEventSource.opened = [];
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(1);
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", () => Promise.resolve({ ok: true, json: () => Promise.resolve({ conversations: [] }) }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a refused badge stream", () => {
  it("is opened again later, backing off, and never while one is retrying by itself", async () => {
    const { unmount } = renderHook(() => useUnreadCount());
    expect(FakeEventSource.opened).toHaveLength(1);

    // A drop: EventSource retries on its own, so no second stream.
    FakeEventSource.opened[0]!.readyState = FakeEventSource.CONNECTING;
    act(() => FakeEventSource.opened[0]!.emit("error"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(FakeEventSource.opened).toHaveLength(1);

    // A refusal: closed for good, so a new one, 30 s later at the most.
    FakeEventSource.opened[0]!.readyState = FakeEventSource.CLOSED;
    act(() => FakeEventSource.opened[0]!.emit("error"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(FakeEventSource.opened).toHaveLength(2);

    // Refused again: twice the wait.
    FakeEventSource.opened[1]!.readyState = FakeEventSource.CLOSED;
    act(() => FakeEventSource.opened[1]!.emit("error"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_000);
    });
    expect(FakeEventSource.opened).toHaveLength(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(FakeEventSource.opened).toHaveLength(3);

    // Unmounted mid-wait: nothing is reopened behind the page's back.
    FakeEventSource.opened[2]!.readyState = FakeEventSource.CLOSED;
    act(() => FakeEventSource.opened[2]!.emit("error"));
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600_000);
    });
    expect(FakeEventSource.opened).toHaveLength(3);
  });
});
