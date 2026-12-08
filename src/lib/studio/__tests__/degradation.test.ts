import { describe, expect, it } from "vitest";

import { degradeLevel, receivePlan, stepFor, type DegradeLevel, type ReceivedTrack } from "../degradation";

/**
 * Video drops before audio, and audio never drops.
 *
 * Walks a line getting worse — good, then fair, then fifteen seconds of poor —
 * and checks what each received track is asked to become at every rung: the
 * camera loses layers first, then goes, and the microphone is received
 * throughout. A shared screen (the past paper) stays legible all the way down.
 */

const camera = (over: Partial<ReceivedTrack> = {}): ReceivedTrack => ({ source: "camera", subscribed: true, lowLayer: false, ...over });
const microphone: ReceivedTrack = { source: "microphone", subscribed: true, lowLayer: false };
const paper: ReceivedTrack = { source: "screen_share", subscribed: true, lowLayer: false };

/** Apply a step the way the classroom does. */
const apply = (track: ReceivedTrack, level: DegradeLevel): ReceivedTrack => {
  const step = stepFor(track, level);
  return {
    ...track,
    ...(step?.subscribe !== undefined ? { subscribed: step.subscribe } : {}),
    ...(step?.lowLayer !== undefined ? { lowLayer: step.lowLayer } : {}),
  };
};

describe("the ladder, in order", () => {
  it("goes full, then lower layers, then video off, as the line gets worse", () => {
    expect(degradeLevel({ lowBandwidth: false, grade: "good" })).toBe("full");
    expect(degradeLevel({ lowBandwidth: false, grade: "fair" })).toBe("layers");
    expect(degradeLevel({ lowBandwidth: false, grade: "poor" })).toBe("layers");
    // Fifteen seconds of poor switches low-bandwidth mode on, which is video off.
    expect(degradeLevel({ lowBandwidth: true, grade: "poor" })).toBe("video-off");
    // Chosen by the person (or the pre-flight) on a good line: still video off.
    expect(degradeLevel({ lowBandwidth: true, grade: "good" })).toBe("video-off");
  });

  it("takes a camera's layers down before it takes the camera away", () => {
    let tutor = camera();
    tutor = apply(tutor, "full");
    expect(tutor).toEqual(camera());

    tutor = apply(tutor, "layers");
    expect(tutor).toEqual(camera({ subscribed: true, lowLayer: true }));

    tutor = apply(tutor, "video-off");
    expect(tutor.subscribed).toBe(false);

    // And back up the same way: on again, at the low layer, then full.
    tutor = apply(tutor, "layers");
    expect(tutor).toEqual(camera({ subscribed: true, lowLayer: true }));
    tutor = apply(tutor, "full");
    expect(tutor).toEqual(camera());
  });

  it("never drops audio, at any level", () => {
    for (const level of ["full", "layers", "video-off"] as const) {
      expect(receivePlan("microphone", level).subscribed).toBe(true);
      expect(receivePlan("screen_share_audio", level).subscribed).toBe(true);
      expect(stepFor(microphone, level)).toBeNull();
    }
    // A microphone found unsubscribed is put back, never left off.
    expect(stepFor({ ...microphone, subscribed: false }, "video-off")).toEqual({ subscribe: true });
  });

  it("keeps the past paper on screen, legible, at every level", () => {
    for (const level of ["full", "layers", "video-off"] as const) {
      expect(stepFor(paper, level)).toBeNull();
    }
  });

  it("asks for nothing when a track is already where the level wants it", () => {
    expect(stepFor(camera(), "full")).toBeNull();
    expect(stepFor(camera({ lowLayer: true }), "layers")).toBeNull();
    expect(stepFor(camera({ subscribed: false }), "video-off")).toBeNull();
  });
});
