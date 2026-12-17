"use client";

import { useEffect, useRef } from "react";
import { ConnectionQuality, Track } from "livekit-client";

import type { Peer } from "./Classroom";

/**
 * One person's video, or the reason there isn't any.
 *
 * A black rectangle is the worst possible answer to "where is my tutor" — it
 * is indistinguishable from a broken page. Every state that isn't live video
 * says what it is in words: camera off, muted, or a weak connection.
 *
 * The track is attached imperatively because that is the only way: LiveKit
 * hands back a `MediaStreamTrack`, and React has no prop for one. `attach()`
 * and `detach()` are what keep the element and the track in step across a
 * resubscribe, which happens on every simulcast layer change.
 */

const QUALITY_LABEL: Partial<Record<ConnectionQuality, string>> = {
  [ConnectionQuality.Poor]: "Weak connection",
  [ConnectionQuality.Lost]: "Connection lost",
};

export function VideoTile({
  peer,
  stage = false,
  videoOnly = false,
}: {
  peer: Peer;
  stage?: boolean;
  /**
   * Render the picture and attach NO audio.
   *
   * A peer can legitimately appear in two places at once — the People pane
   * stays mounted behind `hidden` when the tutor opens the board, and the
   * floating overlay shows the same faces over it. Each tile that attaches
   * audio adds its own live `<audio autoPlay>`, so without this the room
   * plays every remote voice TWICE, slightly out of phase. It reads as an
   * echo on the tutor's microphone and sends them hunting for a hardware
   * fault that is not there.
   *
   * The pane that owns the audio keeps it; every duplicate view passes this.
   */
  videoOnly?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const element = videoRef.current;
    const track = peer.videoTrack;
    if (!element || !track) return;
    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [peer.videoTrack]);

  useEffect(() => {
    const element = audioRef.current;
    const track = peer.audioTrack;
    /**
     * Never play your own microphone back at yourself.
     *
     * Attaching the local audio track creates a feedback loop through the
     * speakers that is unbearable within about a second, and it is the single
     * most common bug in a hand-rolled WebRTC UI.
     */
    if (!element || !track || peer.isLocal || videoOnly) return;
    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [peer.audioTrack, peer.isLocal, videoOnly]);

  const hasVideo = Boolean(peer.videoTrack);
  const isScreen = peer.videoTrack?.source === Track.Source.ScreenShare;
  const warning = QUALITY_LABEL[peer.quality];

  return (
    <div
      className={`relative overflow-hidden rounded-[var(--ac-radius)] border ${
        stage ? "h-full min-h-[40vh]" : "aspect-video w-40 shrink-0 lg:w-full"
      }`}
      style={{
        // A speaking ring, not a flashing border: it has to be noticeable
        // without being something you sit and watch for an hour.
        borderColor: peer.speaking ? "var(--ac-navy-500)" : "var(--ac-line)",
        background: "var(--ac-surface-2)",
      }}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        // The local camera is mirrored, because a preview that isn't feels
        // wrong to everyone. A shared screen never is — mirrored text is
        // unreadable, and the whole point of sharing is that it is read.
        muted
        className={`h-full w-full ${isScreen ? "object-contain" : "object-cover"} ${
          peer.isLocal && !isScreen ? "scale-x-[-1]" : ""
        } ${hasVideo ? "" : "hidden"}`}
      />
      {!peer.isLocal && !videoOnly && <audio ref={audioRef} autoPlay />}
      {/* The ring's second pixel, over the picture: a border that thickened
          moved the video, and the pen on a shared screen, each time somebody
          started or stopped talking. */}
      {peer.speaking && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-[inherit]"
          style={{ boxShadow: "inset 0 0 0 1px var(--ac-navy-500)" }}
        />
      )}

      {/* Small tiles (the strip, the floating faces) are 80–90px tall: a 56px
          avatar plus a caption plus the name badge did not fit, and the badge
          was drawn on top of "Camera off". So the avatar scales with the tile,
          the bottom padding keeps it clear of the badge, and only the stage —
          which has the room — repeats "Camera off" under the avatar; every
          tile says it in the badge. */}
      {!hasVideo && (
        <div className={`flex h-full w-full items-center justify-center ${stage ? "" : "pb-7"}`}>
          <div className="text-center">
            <div
              className={`mx-auto flex items-center justify-center rounded-full font-semibold ${
                stage ? "h-14 w-14 text-lg" : "h-9 w-9 text-[length:var(--ac-text-sm)]"
              }`}
              style={{ background: "var(--ac-navy-500)", color: "#fff" }}
            >
              {peer.name.trim().charAt(0).toUpperCase() || "?"}
            </div>
            {stage && (
              <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                Camera off
              </p>
            )}
          </div>
        </div>
      )}

      <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 px-2 py-1.5">
        <span
          className="truncate rounded px-1.5 py-0.5 text-[length:var(--ac-text-xs)] font-medium"
          style={{ background: "rgba(0,0,0,0.55)", color: "#fff" }}
        >
          {peer.isLocal ? "You" : peer.name}
          {peer.muted && " · muted"}
          {!hasVideo && !stage && " · camera off"}
        </span>
        {warning && (
          <span
            className="shrink-0 rounded px-1.5 py-0.5 text-[length:var(--ac-text-xs)] font-semibold"
            style={{ background: "var(--ac-warn)", color: "#111" }}
          >
            {warning}
          </span>
        )}
      </div>
    </div>
  );
}
