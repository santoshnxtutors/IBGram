import { describe, expect, it } from "vitest";

import {
  MAX_TIMER_MS,
  clockText,
  msLeft,
  parseTimerFrame,
  secondsLeft,
  timerFrame,
  timerFrom,
} from "../class-timer";

/**
 * The class timer's arithmetic and its wire.
 *
 * The wire carries the time left, so every screen's count starts from the
 * moment its own frame arrived. These pin that the count runs from that
 * moment on this device's clock, that a paused timer does not move, and that a
 * frame from another browser cannot set a timer that never ends.
 */

describe("the time left", () => {
  it("runs down from when the frame arrived, by this device's clock, and stands still while paused", () => {
    const running = timerFrom({ left: 180_000, running: true }, 1_000_000)!;
    expect(msLeft(running, 1_000_000)).toBe(180_000);
    expect(secondsLeft(running, 1_010_000)).toBe(170);

    const paused = timerFrom({ left: 170_000, running: false }, 1_000_000)!;
    expect(secondsLeft(paused, 1_000_000 + 600_000)).toBe(170);
  });

  it("rounds up, so 0:00 shows only at the end and the first second is not lost", () => {
    const timer = { left: 60_000, running: true, at: 0 };
    expect(secondsLeft(timer, 1)).toBe(60);
    expect(secondsLeft(timer, 1_000)).toBe(59);
    expect(secondsLeft(timer, 59_999)).toBe(1);
    expect(secondsLeft(timer, 60_000)).toBe(0);
    // Past the end it goes below zero, which is how long "Time's up" has shown.
    expect(secondsLeft(timer, 63_000)).toBe(-3);
  });

  it("is written m:ss", () => {
    expect(clockText(600)).toBe("10:00");
    expect(clockText(69)).toBe("1:09");
    expect(clockText(9)).toBe("0:09");
    expect(clockText(-4)).toBe("0:00");
  });
});

describe("what is told", () => {
  it("is the time left and whether it runs, never an end time", () => {
    const timer = { left: 300_000, running: true, at: 0 };
    expect(timerFrame(timer, 20_000)).toEqual({ left: 280_000, running: true });
    expect(timerFrame({ ...timer, running: false }, 20_000)).toEqual({ left: 300_000, running: false });
  });

  it("is no timer once it has run out, or when there is none", () => {
    expect(timerFrame({ left: 60_000, running: true, at: 0 }, 60_000)).toEqual({ left: null, running: false });
    expect(timerFrame(null, 0)).toEqual({ left: null, running: false });
    expect(timerFrom({ left: null, running: false }, 5)).toBeNull();
  });
});

describe("parseTimerFrame", () => {
  it("reads a running or paused timer, and none", () => {
    expect(parseTimerFrame({ left: 90_000, running: true })).toEqual({ left: 90_000, running: true });
    expect(parseTimerFrame({ left: 90_000.4, running: false })).toEqual({ left: 90_000, running: false });
    expect(parseTimerFrame({ left: null })).toEqual({ left: null, running: false });
  });

  it("caps a timer that would never end", () => {
    expect(parseTimerFrame({ left: 1e12, running: true })).toEqual({ left: MAX_TIMER_MS, running: true });
  });

  it("drops anything else, without throwing", () => {
    for (const raw of [
      null,
      "60",
      [60_000, true],
      { left: 0, running: true },
      { left: -5, running: true },
      { left: Number.NaN, running: true },
      { left: Number.POSITIVE_INFINITY, running: true },
      { left: "60000", running: true },
      { left: 60_000 },
      { left: 60_000, running: "yes" },
      { endsAt: Date.now() + 60_000, running: true },
    ]) {
      expect(parseTimerFrame(raw)).toBeNull();
    }
  });
});
