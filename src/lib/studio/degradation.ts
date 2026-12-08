/**
 * The low-bandwidth ladder, in order. Pure.
 *
 *   1. `layers` — a weak line (LiveKit grades it fair or poor) first takes
 *      every received camera down to its lowest simulcast layer. Faces get
 *      blurrier; nothing disappears.
 *   2. `video-off` — fifteen seconds of a POOR line, the pre-flight, or the
 *      person's own switch stops received cameras altogether (and the
 *      classroom turns their own camera off).
 *   3. Audio is never a step. No level unsubscribes a microphone: a lesson
 *      with no picture is still a lesson, and one with no voice is not.
 *
 * A shared screen is the past paper on screen — the lesson, not a face — so
 * it stays subscribed at full quality at every level.
 */

export type DegradeLevel = "full" | "layers" | "video-off";
export type LineGrade = "good" | "fair" | "poor";

/** Where a person is on the ladder. `lowBandwidth` is the classroom's video-off mode. */
export function degradeLevel({ lowBandwidth, grade }: { lowBandwidth: boolean; grade: LineGrade }): DegradeLevel {
  if (lowBandwidth) return "video-off";
  return grade === "good" ? "full" : "layers";
}

/** What one received track should be at a level. `lowLayer` null: not video, nothing to choose. */
export function receivePlan(source: string, level: DegradeLevel): { subscribed: boolean; lowLayer: boolean | null } {
  if (source === "camera") {
    return level === "video-off" ? { subscribed: false, lowLayer: null } : { subscribed: true, lowLayer: level === "layers" };
  }
  if (source === "screen_share") return { subscribed: true, lowLayer: false };
  // The microphone, a shared tab's audio, anything unknown: always received.
  return { subscribed: true, lowLayer: null };
}

export type ReceivedTrack = { source: string; subscribed: boolean; lowLayer: boolean };
export type TrackStep = { subscribe?: boolean; lowLayer?: boolean };

/** The change one received track needs to sit at `level`, or null when it already does. */
export function stepFor(track: ReceivedTrack, level: DegradeLevel): TrackStep | null {
  const want = receivePlan(track.source, level);
  const step: TrackStep = {};
  if (track.subscribed !== want.subscribed) step.subscribe = want.subscribed;
  if (want.subscribed && want.lowLayer !== null && track.lowLayer !== want.lowLayer) step.lowLayer = want.lowLayer;
  return step.subscribe === undefined && step.lowLayer === undefined ? null : step;
}
