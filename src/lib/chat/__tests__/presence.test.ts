// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-08T10:00:00Z"));
  globalThis.__ibgramChatPresence = undefined;
  vi.resetModules();
});

afterEach(() => vi.useRealTimers());

describe("chat presence", () => {
  it("sweeps stale marks at most once a second, not on every mark", async () => {
    const { markSeen } = await import("../presence");
    const marks = globalThis.__ibgramChatPresence!;

    markSeen("a", "c"); // first mark sweeps
    marks.set("stale:c", { seenAt: 0, typingUntil: 0 });

    // A hub tick marking many streams inside the same second walks the map no more.
    vi.advanceTimersByTime(500);
    for (let i = 0; i < 1_000; i += 1) markSeen(`u-${i}`, "c");
    expect(marks.has("stale:c")).toBe(true);

    vi.advanceTimersByTime(600);
    markSeen("a", "c");
    expect(marks.has("stale:c")).toBe(false);
  });

  it("reports a mark past its window as offline whether or not a sweep ran", async () => {
    const { markSeen, markTyping, presenceOf } = await import("../presence");
    markTyping("a", "c");
    expect(presenceOf("a", "c")).toEqual({ online: true, typing: true });

    vi.advanceTimersByTime(7_000);
    expect(presenceOf("a", "c")).toEqual({ online: true, typing: false });

    vi.advanceTimersByTime(30_000);
    expect(presenceOf("a", "c")).toEqual({ online: false, typing: false });
    markSeen("b", "c");
    expect(presenceOf("b", "c")).toEqual({ online: true, typing: false });
  });
});
