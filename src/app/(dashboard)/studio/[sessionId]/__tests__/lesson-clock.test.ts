import { describe, expect, it } from "vitest";

import { lessonClockText } from "../LessonClock";

const start = Date.UTC(2026, 11, 9, 10, 0);
const end = start + 60 * 60_000;
const at = (minute: number) => start + minute * 60_000;

describe("the lesson clock", () => {
  it("counts down to the start before the class", () => {
    expect(lessonClockText(at(-4), start, end)).toBe("Starts in 4 min");
  });

  it("says how far in and how long is left during the class, from the class's times", () => {
    expect(lessonClockText(at(0), start, end)).toBe("0 min in · 60 min left");
    expect(lessonClockText(at(42), start, end)).toBe("42 min in · 18 min left");
    expect(lessonClockText(at(60), start, end)).toBe("60 min in · 0 min left");
  });

  it("says how far over an overrunning class is", () => {
    expect(lessonClockText(at(67), start, end)).toBe("Over by 7 min");
  });

  it("keeps only what is left, in the short form full screen carries", () => {
    expect(lessonClockText(at(42), start, end, true)).toBe("18 min left");
    expect(lessonClockText(at(-4), start, end, true)).toBe("Starts in 4 min");
    expect(lessonClockText(at(67), start, end, true)).toBe("Over by 7 min");
  });
});
