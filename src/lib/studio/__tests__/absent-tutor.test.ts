import { describe, expect, it } from "vitest";

import { tutorIsAbsent } from "../absent-rule";

const START = new Date("2026-12-07T10:00:00Z");
const at = (minutes: number) => new Date(START.getTime() + minutes * 60_000);
const session = (over: Partial<Parameters<typeof tutorIsAbsent>[0]> = {}) => ({
  status: "scheduled",
  mode: "online",
  scheduledAt: START,
  tutorJoinedAt: null,
  ...over,
});

describe("who counts as an absent tutor", () => {
  it("is absent five minutes after the start with no arrival", () => {
    expect(tutorIsAbsent(session(), at(5))).toBe(true);
  });

  it("is not absent yet at four minutes", () => {
    expect(tutorIsAbsent(session(), at(4))).toBe(false);
  });

  it("is not absent when the tutor joined at T+3, however often they reconnected since", () => {
    expect(tutorIsAbsent(session({ tutorJoinedAt: at(3) }), at(20))).toBe(false);
  });

  it("is not absent for a cancelled or in-person class", () => {
    expect(tutorIsAbsent(session({ status: "cancelled" }), at(10))).toBe(false);
    expect(tutorIsAbsent(session({ mode: "in-person" }), at(10))).toBe(false);
  });

  it("stops escalating an hour after the start", () => {
    expect(tutorIsAbsent(session(), at(61))).toBe(false);
  });
});
