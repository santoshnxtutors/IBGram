import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { MIN_MIC_LEVEL, gradeBandwidth, gradeDevices } from "@/lib/student/preflight";

import { Preflight, micLevelLearned, outcomeFor, peakOf } from "../Preflight";

/**
 * The glue between what the browser measures and what the student is told.
 *
 * `preflight.ts` is already tested at every threshold it owns. What is not
 * covered there — and what this file exists for — is the step before it: the
 * three pure decisions this component makes about a reading before handing it
 * over. Each of them has a plausible wrong version that still compiles and
 * still renders, and every one of those wrong versions tells a student with
 * working hardware that it is broken.
 */

describe("peakOf", () => {
  it("takes the loudest magnitude, not the largest value", () => {
    // A waveform is symmetrical about zero, so the loud half is as likely to
    // be negative as positive. Forgetting the absolute value reads a signal
    // whose peaks happen to fall below the axis as silence.
    expect(peakOf(new Float32Array([-0.8, 0.1, 0.2]))).toBeCloseTo(0.8);
  });

  it("clamps a clipping input to the 0-to-1 scale the grader documents", () => {
    expect(peakOf(new Float32Array([1.4, -2]))).toBe(1);
  });

  it("reports an untouched buffer as exactly zero", () => {
    // Exactly zero is load-bearing: it is the single reading that means the
    // input is dead rather than the room being quiet, so a buffer of zeros
    // must not come back as some small positive number.
    expect(peakOf(new Float32Array(64))).toBe(0);
  });

  it("steps over a NaN sample instead of being poisoned by one", () => {
    // One NaN compared against the running peak makes every later comparison
    // false, and the window returns silence for a microphone that was heard.
    expect(peakOf(new Float32Array([Number.NaN, 0.3]))).toBeCloseTo(0.3);
  });
});

describe("micLevelLearned", () => {
  it("passes digital silence through as a real zero", () => {
    // A muted track delivers exact zeros. That is a measurement, and the
    // grader is entitled to call it silent.
    expect(micLevelLearned(0)).toBe(0);
    expect(gradeDevices({ hasMic: true, hasCamera: true, micLevel: micLevelLearned(0) }).mic.verdict).toBe(
      "silent",
    );
  });

  it("does not call a quiet room a muted microphone", () => {
    // The whole reason this function exists. An open microphone in a silent
    // room reads around 0.01 — fan noise, the street, its own self-noise —
    // and passing that figure straight to the grader would accuse the
    // hardware of being muted on behalf of every student who read the screen
    // without speaking. Which is most of them.
    expect(micLevelLearned(0.01)).toBeUndefined();

    const report = gradeDevices({ hasMic: true, hasCamera: true, micLevel: micLevelLearned(0.01) });
    expect(report.mic.verdict).toBe("unmeasured");
    expect(report.mic.message).toMatch(/say something/i);
    // Unmeasured is not a failure on screen either: nothing has gone wrong
    // yet, so nothing is reported in red.
    expect(outcomeFor(report.mic)).toBe("unknown");
  });

  it("passes a level that cleared the speech threshold straight through", () => {
    expect(micLevelLearned(MIN_MIC_LEVEL)).toBe(MIN_MIC_LEVEL);
    expect(micLevelLearned(0.6)).toBe(0.6);
  });

  it("keeps an absent reading absent", () => {
    // A suspended AudioContext, or a browser with no Web Audio at all, took
    // no measurement. Turning that into a zero would invent the one value
    // that means "your microphone is dead".
    expect(micLevelLearned(undefined)).toBeUndefined();
  });
});

describe("outcomeFor", () => {
  it("shows a missing microphone as a problem and a missing camera as a note", () => {
    // The severity is read off the grader's own `mustFix`, so the screen
    // cannot disagree with the product rule: a lesson without video works, a
    // lesson where the student cannot ask a question is one they watched.
    const nothing = gradeDevices({ hasMic: false, hasCamera: false });
    expect(outcomeFor(nothing.mic)).toBe("fail");
    expect(outcomeFor(nothing.camera)).toBe("warn");
  });

  it("shows working hardware as ready", () => {
    const working = gradeDevices({ hasMic: true, hasCamera: true, micLevel: 0.4, cameraFrames: 30 });
    expect(outcomeFor(working.mic)).toBe("pass");
    expect(outcomeFor(working.camera)).toBe("pass");
  });

  it("does not report a camera that opened but sent nothing as ready", () => {
    // Another app holding the lens, or a shutter over it: permission was
    // granted, so a check that only asked about permission would say "Ready"
    // and the student finds out when the lesson starts.
    const frozen = gradeDevices({ hasMic: true, hasCamera: true, micLevel: 0.4, cameraFrames: 0 });
    expect(frozen.camera.verdict).toBe("silent");
    expect(outcomeFor(frozen.camera)).toBe("warn");
  });
});

describe("the latency the download now carries with it", () => {
  it("names the delay when a long round trip is the only thing wrong", () => {
    // Timing the probe download yields a round-trip figure for free, and
    // passing it on makes this branch reachable in production for the first
    // time. Before the fix beneath it, a fast line with a slow answer was
    // told its connection could not carry video — which sends somebody to a
    // speed test for a problem a speed test cannot see.
    const report = gradeBandwidth({ downKbps: 4_000, rttMs: 600 });
    expect(report.grade).toBe("poor");
    expect(report.limitedBy).toBe("latency");
    expect(report.message).toMatch(/too long to answer/i);
    expect(report.message).not.toMatch(/will carry audio and the board, but not video/);
  });

  it("still blames throughput when throughput is the limit", () => {
    // The guard above must not swallow the common case: a tight pipe with a
    // perfectly normal round trip is a bandwidth problem and says so.
    const report = gradeBandwidth({ downKbps: 180, rttMs: 60 });
    expect(report.limitedBy).toBe("download");
    expect(report.message).toMatch(/audio and the board/);
  });
});

describe("the screen itself", () => {
  afterEach(cleanup);

  /**
   * Every assertion above would still pass if the component threw on mount.
   *
   * jsdom has no `navigator.mediaDevices` and no server to download from, so
   * this is the worst case the pre-flight ever meets: nothing measurable at
   * all. It has to reach a rendered report anyway — three graded rows and a
   * mode — because the alternative is a student staring at "Checking your
   * camera…" forever with no way into the lesson.
   */
  it("reaches a rendered report on a browser that can measure nothing", async () => {
    render(<Preflight />);

    expect(await screen.findByText(/Microphone/)).toBeInTheDocument();
    expect(screen.getByText(/^Camera$/)).toBeInTheDocument();
    expect(screen.getByText(/^Connection$/)).toBeInTheDocument();

    // The mode is stated in words on every report, measured or not. S7 calls
    // a downgrade nobody mentioned the one thing never to ship.
    expect(screen.getByText(/video is on|low-bandwidth mode/i)).toBeInTheDocument();

    // And the door is open: informing is not blocking.
    expect(screen.getByRole("button", { name: /^Go in/ })).toBeEnabled();
  });

  it("names the permission prompt when no device could be opened", async () => {
    // With no `mediaDevices` the grader sees a missing microphone, and the
    // commonest real cause of that is a dismissed prompt. Saying "no
    // microphone found" alone sends a student hunting hardware that is
    // sitting right there.
    render(<Preflight />);
    expect(await screen.findByText(/We cannot see a microphone.*choose Allow/)).toBeInTheDocument();

    // The camera gets the same treatment and a different ending, because a
    // lesson without video still works and the student should be told so
    // rather than left to assume the check failed.
    expect(screen.getByText(/We cannot see a camera.*still join/)).toBeInTheDocument();
  });
});
