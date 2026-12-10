/**
 * The low-bandwidth ladder, in order. Pure.
 *
 *   1. `reduced` — a FAIR line takes every received camera to the middle
 *      simulcast layer. Faces soften; nothing disappears.
 *   2. `layers` — a POOR line takes them to the lowest layer.
 *   3. `video-off` — fifteen seconds of a poor line, the pre-flight, or the
 *      person's own switch stops received cameras altogether (and the
 *      classroom turns their own camera off).
 *   4. Audio is never a step. No level unsubscribes a microphone: a lesson
 *      with no picture is still a lesson, and one with no voice is not.
 *
 * Three rungs of video because the room publishes three simulcast layers
 * (§5.7.2); a fair line dropped straight to the lowest one gave up quality it
 * could carry.
 *
 * A shared screen is the past paper on screen — the lesson, not a face — so
 * it stays subscribed at full quality at every level.
 */

export type DegradeLevel = "full" | "reduced" | "layers" | "video-off";
export type LineGrade = "good" | "fair" | "poor";
/** A received camera's simulcast layer. */
export type Layer = "high" | "medium" | "low";

/** Where a person is on the ladder. `lowBandwidth` is the classroom's video-off mode. */
export function degradeLevel({ lowBandwidth, grade }: { lowBandwidth: boolean; grade: LineGrade }): DegradeLevel {
  if (lowBandwidth) return "video-off";
  if (grade === "good") return "full";
  return grade === "fair" ? "reduced" : "layers";
}

const CAMERA_LAYER: Record<Exclude<DegradeLevel, "video-off">, Layer> = {
  full: "high",
  reduced: "medium",
  layers: "low",
};

/** What one received track should be at a level. `layer` null: not video, nothing to choose. */
export function receivePlan(source: string, level: DegradeLevel): { subscribed: boolean; layer: Layer | null } {
  if (source === "camera") {
    return level === "video-off" ? { subscribed: false, layer: null } : { subscribed: true, layer: CAMERA_LAYER[level] };
  }
  if (source === "screen_share") return { subscribed: true, layer: "high" };
  // The microphone, a shared tab's audio, anything unknown: always received.
  return { subscribed: true, layer: null };
}

export type ReceivedTrack = { source: string; subscribed: boolean; layer: Layer };
export type TrackStep = { subscribe?: boolean; layer?: Layer };

/** The change one received track needs to sit at `level`, or null when it already does. */
export function stepFor(track: ReceivedTrack, level: DegradeLevel): TrackStep | null {
  const want = receivePlan(track.source, level);
  const step: TrackStep = {};
  if (track.subscribed !== want.subscribed) step.subscribe = want.subscribed;
  if (want.subscribed && want.layer !== null && track.layer !== want.layer) step.layer = want.layer;
  return step.subscribe === undefined && step.layer === undefined ? null : step;
}
