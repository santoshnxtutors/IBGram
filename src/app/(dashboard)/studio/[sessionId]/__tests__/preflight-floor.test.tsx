import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Preflight } from "../Preflight";

/**
 * The one red alarm on the pre-flight: "Going in now will not work."
 *
 * It swaps the primary button for "Check again" and is announced as an alert,
 * so it must rest on a figure this screen actually timed. It used to fire off
 * `navigator.connection.downlink` as well — a rounded, possibly minutes-old
 * browser estimate that the very same row labels "not measured just now" —
 * which told a student on a working line that nobody would hear them.
 *
 * jsdom has no media devices, so both device probes come back unopened in a
 * moment and the connection is the only thing these tests vary.
 */

/** 85 KB, close to the real probe file; the figure is derived from the bytes that arrive. */
const PROBE_BYTES = 85_000;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "connection");
});

describe("the speech-floor alarm", () => {
  it("does not sound off the browser's own estimate", async () => {
    // The download probe fails, so the screen falls back to the estimate —
    // 50 kbps, below the floor.
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))));
    Object.defineProperty(navigator, "connection", { configurable: true, value: { downlink: 0.05 } });

    render(<Preflight />);

    // The estimate is still reported, under its own name...
    expect(await screen.findByText(/read from your browser's own estimate/)).toBeInTheDocument();
    // ...but it is not evidence enough to tell anybody going in will not work.
    expect(screen.queryByText(/Going in now will not work/)).toBeNull();
    expect(screen.getByRole("button", { name: "Go in" })).toBeEnabled();
  });

  it("still sounds when a timed download comes in below the floor", async () => {
    // The guard above must not have switched the alarm off altogether: 85 KB
    // in seven seconds is ~97 kbps, measured, and below the 100 kbps floor.
    const realNow = performance.now.bind(performance);
    let slow = 0;
    vi.spyOn(performance, "now").mockImplementation(() => realNow() + slow);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        slow = 7_000;
        return new Response(new Uint8Array(PROBE_BYTES));
      }),
    );

    render(<Preflight />);

    expect(await screen.findByText(/Going in now will not work/)).toBeInTheDocument();
    expect(screen.getByText(/timed a \d+ KB download from this site/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Go in anyway" })).toBeInTheDocument();
  });
});
