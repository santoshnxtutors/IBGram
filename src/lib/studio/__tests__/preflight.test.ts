import { describe, expect, it } from "vitest";

import { OUTCOMES, PREFLIGHT_TONE, preflightResultsSchema, summarisePreflight } from "../preflight";

const at = new Date("2026-12-08T09:55:00.000Z");
const check = (id: string, outcome: string) => ({ id, label: id === "mic" ? "Microphone" : "Camera", outcome, detail: "" });

describe("summarisePreflight", () => {
  it("names the checks that did not pass and takes the worst outcome", () => {
    const summary = summarisePreflight(
      { results: { checks: [check("mic", "fail"), check("camera", "warn")], mode: "normal", belowSpeechFloor: false }, createdAt: at, sessionId: "s1" },
      "s1",
    );
    expect(summary).toEqual({ worst: "fail", line: "Microphone: problem · Camera: weak", at: at.toISOString(), thisClass: true });
  });

  it("treats a line below the speech floor as a failure and marks an earlier class", () => {
    const summary = summarisePreflight(
      { results: { checks: [check("mic", "pass")], mode: "low-bandwidth", belowSpeechFloor: true }, createdAt: at, sessionId: "old" },
      "s1",
    );
    expect(summary?.worst).toBe("fail");
    expect(summary?.thisClass).toBe(false);
  });

  it("refuses a row a browser wrote in the wrong shape", () => {
    expect(summarisePreflight({ results: { checks: "lol" }, createdAt: at, sessionId: null }, null)).toBeNull();
    const bad = preflightResultsSchema.safeParse({ checks: [check("mic", "great")], mode: "normal", belowSpeechFloor: false });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.error.issues[0]!.message).toMatch(/pass, warn, fail or unknown/);
  });
});

describe("PREFLIGHT_TONE", () => {
  it("gives every outcome its own mark and words, never colour alone", () => {
    const marks = OUTCOMES.map((outcome) => PREFLIGHT_TONE[outcome].mark);
    const words = OUTCOMES.map((outcome) => PREFLIGHT_TONE[outcome].word);
    expect(new Set(marks).size).toBe(OUTCOMES.length);
    expect(new Set(words).size).toBe(OUTCOMES.length);
    for (const word of words) expect(word).toMatch(/Device check/);
  });
});
