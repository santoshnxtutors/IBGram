import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IdleWatch } from "../IdleWatch";

/**
 * The client half of the idle sign-out. The server refuses a stale session
 * whatever this does; these pin the two ways this half could quietly keep an
 * unattended console alive or sign out someone who is working.
 */
const IDLE_S = 1800;
const IDLE_MS = IDLE_S * 1000;

const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
const activityCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).includes("/auth/activity/")).length;

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("IdleWatch", () => {
  it("does not count a browser-driven scroll as someone being here", async () => {
    render(<IdleWatch idleSeconds={IDLE_S} idleLeftMs={IDLE_MS - 61_000} />);
    const child = document.createElement("div");
    document.body.appendChild(child);

    await act(async () => {
      child.dispatchEvent(new Event("scroll"));
      document.dispatchEvent(new Event("scroll"));
    });
    expect(activityCalls()).toBe(0);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown"));
    });
    expect(activityCalls()).toBe(1);
  });

  it("starts from the server's mark, so a mount is not activity", async () => {
    // The server's mark is 45 s old: the first input 20 s later is past the
    // one-ping-a-minute throttle. Counting from the mount, it would not be.
    render(<IdleWatch idleSeconds={IDLE_S} idleLeftMs={IDLE_MS - 45_000} />);
    await act(async () => {
      vi.advanceTimersByTime(20_000);
      window.dispatchEvent(new Event("pointermove"));
    });
    expect(activityCalls()).toBe(1);
  });

  it("warns on the server's deadline after a page change remounts it", async () => {
    render(<IdleWatch idleSeconds={IDLE_S} idleLeftMs={30_000} />);
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });

  it("signs out when the server's deadline passes, with no input", async () => {
    render(<IdleWatch idleSeconds={IDLE_S} idleLeftMs={2_000} />);
    await act(async () => {
      vi.advanceTimersByTime(3_000);
    });
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/auth/logout/"))).toBe(true);
    expect(activityCalls()).toBe(0);
  });
});
