import { describe, expect, it } from "vitest";

import { degradeLevel, receivePlan, stepFor, type DegradeLevel, type ReceivedTrack } from "../degradation";

/**
 * Video drops before audio, and audio never drops.
 *
 * Walks a line getting worse — good, then fair, then poor, then fifteen
 * seconds of poor — and checks what each received track is asked to become at
 * every rung: the camera steps down through the three simulcast layers, then
 * goes, and the microphone is received throughout. A shared screen (the past
 * paper) stays legible all the way down.
 */

const camera = (over: Partial<ReceivedTrack> = {}): ReceivedTrack => ({ source: "camera", subscribed: true, layer: "high", ...over });
const microphone: ReceivedTrack = { source: "microphone", subscribed: true, layer: "high" };
const paper: ReceivedTrack = { source: "screen_share", subscribed: true, layer: "high" };
const LEVELS = ["full", "reduced", "layers", "video-off"] as const;

/** Apply a step the way the classroom does. */
const apply = (track: ReceivedTrack, level: DegradeLevel): ReceivedTrack => {
  const step = stepFor(track, level);
  return {
    ...track,
    ...(step?.subscribe !== undefined ? { subscribed: step.subscribe } : {}),
    ...(step?.layer !== undefined ? { layer: step.layer } : {}),
  };
};

describe("the ladder, in order", () => {
  it("goes full, then the middle layer, then the lowest, then video off, as the line gets worse", () => {
    expect(degradeLevel({ lowBandwidth: false, grade: "good" })).toBe("full");
    expect(degradeLevel({ lowBandwidth: false, grade: "fair" })).toBe("reduced");
    expect(degradeLevel({ lowBandwidth: false, grade: "poor" })).toBe("layers");
    // Fifteen seconds of poor switches low-bandwidth mode on, which is video off.
    expect(degradeLevel({ lowBandwidth: true, grade: "poor" })).toBe("video-off");
    // Chosen by the person (or the pre-flight) on a good line: still video off.
    expect(degradeLevel({ lowBandwidth: true, grade: "good" })).toBe("video-off");
  });

  it("steps a camera down one layer at a time before it takes the camera away, and back up the same way", () => {
    let tutor = camera();
    tutor = apply(tutor, "full");
    expect(tutor).toEqual(camera());

    tutor = apply(tutor, "reduced");
    expect(tutor).toEqual(camera({ layer: "medium" }));

    tutor = apply(tutor, "layers");
    expect(tutor).toEqual(camera({ layer: "low" }));

    tutor = apply(tutor, "video-off");
    expect(tutor.subscribed).toBe(false);

    tutor = apply(tutor, "layers");
    expect(tutor).toEqual(camera({ layer: "low" }));
    tutor = apply(tutor, "reduced");
    expect(tutor).toEqual(camera({ layer: "medium" }));
    tutor = apply(tutor, "full");
    expect(tutor).toEqual(camera());
  });

  it("never drops audio, at any level", () => {
    for (const level of LEVELS) {
      expect(receivePlan("microphone", level).subscribed).toBe(true);
      expect(receivePlan("screen_share_audio", level).subscribed).toBe(true);
      expect(stepFor(microphone, level)).toBeNull();
    }
    // A microphone found unsubscribed is put back, never left off.
    expect(stepFor({ ...microphone, subscribed: false }, "video-off")).toEqual({ subscribe: true });
  });

  it("keeps the past paper on screen, legible, at every level", () => {
    for (const level of LEVELS) {
      expect(stepFor(paper, level)).toBeNull();
    }
  });

  it("asks for nothing when a track is already where the level wants it", () => {
    expect(stepFor(camera(), "full")).toBeNull();
    expect(stepFor(camera({ layer: "medium" }), "reduced")).toBeNull();
    expect(stepFor(camera({ layer: "low" }), "layers")).toBeNull();
    expect(stepFor(camera({ subscribed: false }), "video-off")).toBeNull();
  });
});
