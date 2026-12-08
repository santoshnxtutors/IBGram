import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * How an open thread stays current.
 *
 * Each open thread polled its detail and the whole list every five seconds
 * beside its stream, whatever the stream did, and each poll marked the thread
 * read with an UPDATE. At a few hundred open threads that was most of the
 * site's database traffic, to learn nothing. So:
 *
 *   1. **The stream is the delivery path.** While it is up the thread is only
 *      re-read once a minute, for receipts and unsends.
 *   2. **The poll is the fallback.** When the stream drops, the page asks for
 *      what came after its newest message, backing off while nothing comes.
 *   3. **Reading is a POST**, made when the other side's message is on
 *      screen, never a side effect of loading.
 */

vi.mock("../report-action", () => ({ reportMessageAction: vi.fn() }));

const { DashboardThreads } = await import("../DashboardThreads");
const { UNREAD_CHANGED_EVENT } = await import("@/components/dashboard/Sidebar");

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

  removeEventListener(type: string, fn: Listener) {
    this.listeners.get(type)?.delete(fn);
  }

  close() {
    this.readyState = FakeEventSource.CLOSED;
  }

  emit(type: string, data: unknown = {}) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
}

const THREAD = "c-1";

const line = (id: string, second: number, mine: boolean, read = true) => ({
  id,
  senderId: mine ? "u-me" : "u-tutor",
  body: id,
  kind: "text",
  attachmentUrl: null,
  attachmentName: null,
  attachmentMime: null,
  attachmentSize: null,
  meta: null,
  createdAt: `2026-11-30T12:00:${String(second).padStart(2, "0")}.000Z`,
  readAt: read ? "2026-11-30T12:01:00.000Z" : null,
  deletedAt: null,
  replyToId: null,
  replyTo: null,
  mine,
});

let page: ReturnType<typeof line>[] = [];
let calls: Array<{ url: string; method: string }> = [];

const reply = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

const detailReads = () => calls.filter((c) => c.method === "GET" && c.url.startsWith(`/api/chat/conversations/${THREAD}/`));
const readPosts = () => calls.filter((c) => c.method === "POST" && c.url === `/api/chat/conversations/${THREAD}/read/`);
const threadStream = () => FakeEventSource.opened.find((s) => s.url.includes("?c="))!;

async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(async () => {
  FakeEventSource.opened = [];
  calls = [];
  page = [line("m-1", 1, false), line("m-2", 2, true)];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  // The top of every jittered range, so the schedule can be read off exactly.
  vi.spyOn(Math, "random").mockReturnValue(1);
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET" });
    if (url === "/api/chat/conversations/") {
      return reply({
        conversations: [
          {
            id: THREAD, viewerRole: "student", status: "active", permanent: true, lastMessageAt: null, unread: 0,
            other: { id: "u-tutor", name: "Vikram", avatarUrl: null }, preview: null, previewMine: false,
          },
        ],
      });
    }
    if (url === "/api/auth/me/") return reply({ data: { user: { id: "u-me", accountType: "student" } } });
    if (url.startsWith(`/api/chat/conversations/${THREAD}/`) && (init?.method ?? "GET") === "GET") {
      const messages = url.includes("?after=") ? [] : page;
      return reply({
        conversation: {
          id: THREAD, viewerRole: "student", status: "active", permanent: true, firstUnreadId: null, hasOlder: false,
          other: { id: "u-tutor", name: "Vikram", avatarUrl: null }, messages,
        },
      });
    }
    return reply({ ok: true });
  });

  render(<DashboardThreads />);
  await wait(0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("an open thread", () => {
  it("is not polled while its stream is up", async () => {
    expect(detailReads()).toHaveLength(1);
    act(() => threadStream().emit("ready"));

    await wait(55_000);

    // Was a detail and a list request every five seconds: twenty-two of them by now.
    expect(detailReads()).toHaveLength(1);
  });

  it("polls for what came after its newest message while the stream is down, backing off", async () => {
    act(() => threadStream().emit("ready"));
    threadStream().readyState = FakeEventSource.CONNECTING;
    act(() => threadStream().emit("error"));

    await wait(5_000);
    expect(detailReads().map((c) => c.url)).toEqual([
      `/api/chat/conversations/${THREAD}/`,
      `/api/chat/conversations/${THREAD}/?after=m-2`,
    ]);

    // Nothing came, so the next look waits twice as long.
    await wait(9_000);
    expect(detailReads()).toHaveLength(2);
    await wait(1_000);
    expect(detailReads()).toHaveLength(3);

    // Back up: the poll stands down, and one catch-up covers the gap.
    act(() => threadStream().emit("ready"));
    await wait(0);
    expect(detailReads()).toHaveLength(4);
    await wait(40_000);
    expect(detailReads()).toHaveLength(4);
  });
});

describe("reading", () => {
  it("is never marked by loading the thread", async () => {
    // Everything on screen is already read: nothing to tell the server.
    await wait(2_000);
    expect(readPosts()).toEqual([]);
  });

  it("is marked by a POST when the other side's message is on screen", async () => {
    act(() => threadStream().emit("message", line("m-3", 3, false, false)));
    await wait(1_000);

    expect(readPosts()).toHaveLength(1);
  });

  it("tells the shell's unread badge once the read is recorded", async () => {
    // A read sends no stream frame, and the badge skips its poll while the
    // stream is live, so without this it kept counting what was just read.
    const heard = vi.fn();
    window.addEventListener(UNREAD_CHANGED_EVENT, heard);
    try {
      act(() => threadStream().emit("message", line("m-3", 3, false, false)));
      await wait(1_000);
      expect(heard).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(UNREAD_CHANGED_EVENT, heard);
    }
  });
});
