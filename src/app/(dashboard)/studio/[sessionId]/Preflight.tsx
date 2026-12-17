"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Mic, MicOff, Video, VideoOff } from "lucide-react";

import {
  MIN_MIC_LEVEL,
  USABLE_KBPS,
  gradeBandwidth,
  gradeDevices,
  recommendedMode,
  type BandwidthProbe,
  type DeviceCheck,
  type DeviceProbe,
  type ModeRecommendation,
} from "@/lib/student/preflight";
import type { PreflightResults } from "@/lib/studio/preflight";

/**
 * The check before the door, every time.
 *
 * §7 T6: *"Pre-flight device and bandwidth check first, every time."* Every
 * time, not once — a tutor's headset works on Tuesday and is on the wrong
 * input on Wednesday, and the five seconds this takes is cheaper than the two
 * minutes of "can you hear me?" it replaces.
 *
 * ## It informs; it does not block
 *
 * A poor connection is a warning with a sentence attached, never a refusal.
 * A line that cannot carry video gets low-bandwidth mode, which is a feature.
 * The one case treated as a problem — a link below the speech floor, where
 * there is nothing left to trade away — is shown as what it is, with "Check
 * again" as the obvious action and going in anyway demoted to a second,
 * plainly worded button. Said, not locked.
 *
 * ## This file measures; `lib/student/preflight.ts` judges
 *
 * That split is deliberate and it is the only reason any of these verdicts
 * can be tested: thresholds buried inside a `getUserMedia` callback are
 * thresholds nobody has checked. Everything below produces numbers — a peak
 * input level, a decoded frame count, a timed download — and hands them to
 * `gradeDevices`, `gradeBandwidth` and `recommendedMode`, which own every
 * sentence the student reads and every threshold behind it.
 *
 * ## The numbers are measured or absent, never invented
 *
 * Bandwidth is timed against a real file on this site and the figure is
 * derived from the bytes that actually arrived. When the probe cannot run it
 * falls back to the browser's own `navigator.connection.downlink`, named in
 * the UI as what it is, and when neither works the grader is given nothing
 * and says so. The same rule governs the devices: a reading the probe never
 * took is passed as absent rather than as a zero, because a zero is an
 * accusation and this screen is not entitled to make one.
 *
 * ## The camera light goes out again
 *
 * Each device is held open only as long as it takes to learn something from
 * it, then given straight back in a `finally` — so an exception, or somebody
 * navigating away mid-probe, still turns the light off. The one exception is
 * the camera somebody is going in with: its stream becomes their self-view
 * rather than being closed and opened again a second later, and goes back the
 * moment the camera is switched off or the screen is left.
 */

/**
 * A real file in `public/`, chosen for size.
 *
 * ~83 KB: long enough to time, small enough that a tutor on a tight mobile
 * link does not pay for the check. Its length is read from what arrived rather
 * than hardcoded, so the figure cannot drift away from the file.
 *
 * It under-reports a fast connection, because a transfer this short finishes
 * inside TCP slow start. That is the safe direction to be wrong in — the
 * check's job is to catch a link that cannot carry a lesson, not to win a
 * speed test.
 */
const PROBE_PATH = "/logo-512.png";
const PROBE_TIMEOUT_MS = 8_000;

/**
 * How long a device stays open while we watch it.
 *
 * Long enough to tell a working camera from a frozen one: the grader's floor
 * is three decoded frames, and even the slowest phone front camera at 10fps
 * clears that several times over inside this window. Longer would grade a
 * microphone more confidently and leave the camera light on while somebody
 * reads the screen, which is its own kind of alarming — the microphone does
 * not need it, because a student who stays quiet is reported as unmeasured
 * rather than guessed at.
 */
const SAMPLE_MS = 1_200;

/** How often the analyser is read inside that window. */
const SAMPLE_STEP_MS = 100;

const CAMERA_KEY = "ibgram.studio.cameraId";
const MIC_KEY = "ibgram.studio.micId";
/** "on" or "off" as the room opens, kept beside the devices themselves. */
const CAMERA_ON_KEY = "ibgram.studio.cameraOn";
const MIC_ON_KEY = "ibgram.studio.micOn";

export type PreflightDevices = {
  cameraId: string | null;
  microphoneId: string | null;
  /**
   * False when `recommendedMode` chose low-bandwidth mode: the line cannot
   * carry a video layer on top of speech and the board.
   *
   * The classroom opens in that mode — camera video withheld both ways, the
   * camera button gone, and a switch in the bar to bring video back. Turning
   * the camera on here anyway is pressing that switch early, so it makes this
   * true. What is switched on is `micOn` and `camOn`, not this.
   */
  video: boolean;
  /**
   * Switched on as the room opens — "How you go in". Never true for a device
   * the check could not find, or for somebody whose seat cannot publish.
   */
  micOn: boolean;
  camOn: boolean;
};

type Props = {
  /** Called when the person chooses to go in. */
  onEnter?: () => void;
  /** The remembered device choice, so the room can open the right ones. */
  onDevices?: (devices: PreflightDevices) => void;
  /** Each finished run, so the room can keep it for the tutor and ops. */
  onReport?: (results: PreflightResults) => void;
  /** Whose first-time choice applies: a tutor goes in seen and heard, a student heard, anybody else neither. */
  role?: string;
  /** A seat that cannot publish has nothing to switch on, so it is offered nothing. */
  canPublish?: boolean;
};

export type Outcome = "pass" | "warn" | "fail" | "unknown";

type Check = {
  id: string;
  label: string;
  outcome: Outcome;
  /** What it means and what to do about it, in plain words. */
  detail: string;
};

type Report = {
  checks: Check[];
  mode: ModeRecommendation;
  /**
   * The link cannot carry speech, which is the one state this screen treats
   * as a problem rather than a trade-off.
   */
  belowSpeechFloor: boolean;
  cameras: MediaDeviceInfo[];
  microphones: MediaDeviceInfo[];
  /** The check's camera, still open, for the self-view to take over. */
  preview?: MediaStream;
};

/** `localStorage` throws outright in private mode, so every touch is wrapped. */
function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // A remembered device is a convenience. Losing it is not a failure.
  }
}

/**
 * The remembered choice, else the first-time one: a tutor goes in seen and
 * heard, a student heard, and anybody sitting in — a parent, staff — neither,
 * so a household is not on the lesson's sound unless somebody chose it.
 */
function chosen(who: { publish: boolean; tutor: boolean; speaks: boolean }): { mic: boolean; camera: boolean } {
  const kept = (key: string, first: boolean) => {
    const value = readStored(key);
    return value === null ? first : value === "on";
  };
  return { mic: who.publish && kept(MIC_ON_KEY, who.speaks), camera: who.publish && kept(CAMERA_ON_KEY, who.tutor) };
}

function stopTracks(stream: MediaStream | null | undefined): void {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

/* ------------------------------------------------------------------ *
 * reading the hardware
 * ------------------------------------------------------------------ */

/**
 * Loudest sample in the window, 0 to 1.
 *
 * Float time-domain data, not the byte flavour, because the byte flavour is
 * 8-bit around a midpoint: a genuinely quiet room quantises onto that
 * midpoint and reads as digital silence, and digital silence is the one
 * reading this screen treats as proof of a dead input. Floats keep a real
 * noise floor above zero, which is what separates "muted" from "quiet".
 *
 * Clamped at 1 because a clipping input exceeds it and the grader documents a
 * 0-to-1 scale.
 */
export function peakOf(samples: Float32Array): number {
  let peak = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const level = Math.abs(samples[index]);
    // A NaN sample would poison the peak and every comparison after it.
    if (Number.isFinite(level) && level > peak) peak = level;
  }
  return Math.min(1, peak);
}

/**
 * What the window actually established about the microphone, which is not the
 * same as the number it read.
 *
 * An open microphone in a silent room still returns something — self-noise, a
 * fan, the street outside — so a peak of exactly zero is the only reading
 * that proves the input itself is dead rather than the room. A level between
 * zero and the speech threshold is therefore reported as no measurement at
 * all, and the grader answers that with "say something" instead of accusing a
 * working microphone of being muted. The student who read this screen in
 * silence is the common case, not the broken one.
 */
export function micLevelLearned(peak: number | undefined): number | undefined {
  if (peak === undefined) return undefined;
  if (peak === 0) return 0;
  return peak >= MIN_MIC_LEVEL ? peak : undefined;
}

/**
 * How loudly to say it, taken from the grader rather than decided again here.
 *
 * `mustFix` is already the product's judgement about which device problem is
 * worth stopping for — no microphone means a lesson the student watched, no
 * camera means the lesson working as designed — so deriving the severity from
 * it keeps one answer to that question instead of two that can drift apart.
 */
export function outcomeFor(check: DeviceCheck): Outcome {
  if (check.verdict === "ok") return "pass";
  if (check.verdict === "unmeasured") return "unknown";
  return check.mustFix ? "fail" : "warn";
}

type Sample = {
  /** The device was found AND opened. */
  opened: boolean;
  /**
   * The browser refused, rather than failing to find anything.
   *
   * A cause the grader cannot see: from a pure probe a blocked device and an
   * absent one are the same missing device. It is also the most actionable
   * thing on this screen, which is why it is carried separately.
   */
  blocked: boolean;
};

function refused(error: unknown): Sample {
  // Matched on the DOMException name, never the message: the messages differ
  // by browser and by locale, so a substring match on them is a guess that
  // reads like a diagnosis.
  const name = (error as { name?: string } | null)?.name;
  return { opened: false, blocked: name === "NotAllowedError" || name === "SecurityError" };
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * Open the microphone, listen for a moment, give it back.
 *
 * Separate from the camera on purpose: a combined request that fails cannot
 * say whether the microphone was refused or the laptop has no camera, and
 * those two need different sentences.
 */
async function sampleMic(): Promise<Sample & { peak: number | undefined }> {
  if (!navigator.mediaDevices?.getUserMedia) {
    return { opened: false, blocked: false, peak: undefined };
  }

  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;

  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });

    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return { opened: true, blocked: false, peak: undefined };

    context = new Ctor();

    /**
     * A context that never starts reads exact zeros, and exact zero is the one
     * level treated as a dead input.
     *
     * Autoplay policy can leave it suspended when the page was opened from a
     * link rather than a tap, so the state is checked and an unstarted context
     * reports no measurement at all rather than a silence it never heard.
     */
    await context.resume().catch(() => {});
    if (context.state !== "running") return { opened: true, blocked: false, peak: undefined };

    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    context.createMediaStreamSource(stream).connect(analyser);

    const samples = new Float32Array(analyser.fftSize);
    let peak = 0;
    const until = Date.now() + SAMPLE_MS;

    while (Date.now() < until) {
      await wait(SAMPLE_STEP_MS);
      analyser.getFloatTimeDomainData(samples);
      peak = Math.max(peak, peakOf(samples));
      // Heard clearly. Nothing a longer window could add to that verdict, and
      // holding the microphone open past the answer is just rudeness.
      if (peak >= MIN_MIC_LEVEL) break;
    }

    return { opened: true, blocked: false, peak };
  } catch (error) {
    return { ...refused(error), peak: undefined };
  } finally {
    for (const track of stream?.getTracks() ?? []) track.stop();
    await context?.close().catch(() => {});
  }
}

/**
 * Open the camera, count the frames it actually decodes, give it back.
 *
 * A granted permission is not a working camera. Another app holding the lens,
 * or a privacy shutter, produces a stream whose frames never arrive — and the
 * student is told their camera works right up until the lesson starts. The
 * count comes from the element rather than the track because the element is
 * where the decoder reports, and it is the only number that tells those two
 * apart.
 *
 * `keep` hands the stream back open instead, for the self-view of somebody
 * going in with their camera on.
 */
async function sampleCamera(keep: boolean): Promise<Sample & { frames: number | undefined; stream?: MediaStream }> {
  if (!navigator.mediaDevices?.getUserMedia) {
    return { opened: false, blocked: false, frames: undefined };
  }

  let stream: MediaStream | undefined;
  let handed = false;
  const element = document.createElement("video");

  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: true });

    element.srcObject = stream;
    element.muted = true;
    element.playsInline = true;
    // Never attached to the document: this is a measurement, not a preview,
    // and a self-view nobody asked for is a surprise of its own.
    await element.play().catch(() => {});
    await wait(SAMPLE_MS);

    // Optional call, not a cast: Safari before 15 has no playback quality at
    // all, and an absent counter has to read as "we did not see a picture
    // yet" rather than as zero frames.
    const frames = element.getVideoPlaybackQuality?.().totalVideoFrames;
    handed = keep;
    return {
      opened: true,
      blocked: false,
      frames: typeof frames === "number" ? frames : undefined,
      stream: handed ? stream : undefined,
    };
  } catch (error) {
    return { ...refused(error), frames: undefined };
  } finally {
    if (!handed) stopTracks(stream);
    element.srcObject = null;
  }
}

/* ------------------------------------------------------------------ *
 * reading the line
 * ------------------------------------------------------------------ */

type Link = {
  downKbps: number;
  rttMs: number | undefined;
  how: string;
  /** Timed just now, rather than read from the browser's rolling estimate. */
  measured: boolean;
};

/**
 * Round-trip time, borrowed from the download that just happened.
 *
 * Time to first byte on a static file from our own origin is one round trip
 * plus however long the web server took to read it off disk. That is not the
 * round trip, but it is close enough to separate 40 ms from 400 ms, and those
 * are the only two answers that change what the student is told. It can only
 * over-report, so it can only pull a grade down — and to pull one down to the
 * point of turning video off it would need a third of a second of latency on
 * a static image.
 *
 * Absent rather than zero when there is no entry: the grader drops a signal
 * it was not given and scores the rest.
 */
function timeToFirstByte(url: string): number | undefined {
  try {
    const entries = performance.getEntriesByName(new URL(url, window.location.href).href);
    const entry = entries[entries.length - 1] as PerformanceResourceTiming | undefined;
    if (!entry || entry.requestStart <= 0 || entry.responseStart < entry.requestStart) {
      return undefined;
    }
    return Math.round(entry.responseStart - entry.requestStart);
  } catch {
    return undefined;
  }
}

/**
 * Time a real download and report what it measured.
 *
 * `cache: "no-store"` plus a changing query, or the second check reads the
 * disk cache and reports a connection the person does not have.
 */
async function measureBandwidth(): Promise<Link | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  const url = `${PROBE_PATH}?preflight=${Date.now()}`;

  try {
    const started = performance.now();
    const response = await fetch(url, { cache: "no-store", signal: controller.signal });
    if (!response.ok) throw new Error("probe unavailable");

    const bytes = (await response.arrayBuffer()).byteLength;
    const seconds = (performance.now() - started) / 1_000;
    if (bytes > 0 && seconds > 0) {
      return {
        downKbps: Math.round((bytes * 8) / 1_000 / seconds),
        rttMs: timeToFirstByte(url),
        how: `timed a ${Math.round(bytes / 1_024)} KB download from this site`,
        measured: true,
      };
    }
    throw new Error("no usable sample");
  } catch {
    /**
     * The browser's own rolling estimate, as a fallback.
     *
     * Named in the UI as what it is, because it is not a measurement taken
     * now: Chrome rounds it and caps it at 10 Mbps, and Safari and Firefox do
     * not report it at all. No latency comes with it, so none is claimed.
     */
    const downlink = (
      navigator as Navigator & { connection?: { downlink?: number } }
    ).connection?.downlink;

    if (typeof downlink === "number" && downlink > 0) {
      return {
        downKbps: Math.round(downlink * 1_000),
        rttMs: undefined,
        how: "read from your browser's own estimate, not measured just now",
        measured: false,
      };
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ *
 * the report
 * ------------------------------------------------------------------ */

function deviceRow(id: string, label: string, check: DeviceCheck, sample: Sample, deviceLabel?: string): Check {
  /**
   * The padlock sentence is this file's to add, not the grader's: a refusal is
   * a cause a pure probe cannot distinguish from an absence, and the fix for
   * it is specific enough to be worth saying outright.
   */
  const detail = sample.blocked
    ? `Your browser blocked the ${label.toLowerCase()}. Click the padlock in the address bar, allow it for this site, then check again.`
    : check.verdict === "ok" && deviceLabel
      ? `${check.message} (${deviceLabel})`
      : check.message;

  return { id, label, outcome: outcomeFor(check), detail };
}

async function runChecks(keepCamera: boolean): Promise<Report> {
  const mic = await sampleMic();
  const camera = await sampleCamera(keepCamera);

  /**
   * Enumerated after the probe, never before.
   *
   * Without a granted permission the browser returns entries with empty
   * labels, so a picker built before the probe offers "Camera 1" and
   * "Camera 2" and asks somebody to guess which is the external one.
   */
  let found: MediaDeviceInfo[] = [];
  try {
    found = await navigator.mediaDevices.enumerateDevices();
  } catch {
    found = [];
  }

  const cameras = found.filter((d) => d.kind === "videoinput");
  const microphones = found.filter((d) => d.kind === "audioinput");
  const link = await measureBandwidth();

  const probe: DeviceProbe = {
    hasMic: mic.opened,
    hasCamera: camera.opened,
    micLevel: micLevelLearned(mic.peak),
    cameraFrames: camera.frames,
  };
  const devices = gradeDevices(probe);

  /**
   * Upload is left out, not guessed at.
   *
   * A browser has nothing to push against, so there is no honest upload
   * figure to give. Filling the field with the download reading — which is
   * what this screen used to do — invents the signal that actually decides a
   * mobile student's lesson, and `gradeBandwidth` scores the signals it was
   * given rather than penalising the ones it was not.
   */
  const line: BandwidthProbe = link ? { downKbps: link.downKbps, rttMs: link.rttMs } : {};
  const bandwidth = gradeBandwidth(line);
  const mode = recommendedMode(bandwidth.grade);
  // The one red alarm on this screen, so it waits for a figure timed just now.
  // The browser's estimate is rounded and can be minutes old, and the same row
  // already says so — "Going in now will not work" off it would be a guess.
  const belowSpeechFloor = link !== null && link.measured && link.downKbps < USABLE_KBPS;

  const checks: Check[] = [
    deviceRow("mic", "Microphone", devices.mic, mic, microphones[0]?.label),
    deviceRow("camera", "Camera", devices.camera, camera, cameras[0]?.label),
    {
      id: "connection",
      label: "Connection",
      /**
       * A poor line is a trade-off, not a fault — low-bandwidth mode is the
       * product working. Only the speech floor is a problem, because below it
       * there is nothing left to give up.
       */
      outcome:
        bandwidth.grade === null
          ? "unknown"
          : belowSpeechFloor
            ? "fail"
            : bandwidth.grade === "good"
              ? "pass"
              : "warn",
      detail: link
        ? `About ${formatSpeed(link.downKbps)} down${
            link.rttMs === undefined ? "" : `, ${link.rttMs} ms to first byte`
          } — ${link.how}. ${bandwidth.message}`
        : bandwidth.message,
    },
  ];

  return { checks, mode, belowSpeechFloor, cameras, microphones, preview: camera.stream };
}

/** Readable at both ends: "0.4 Mbps" is a rounding artefact, "380 kbps" is a fact. */
function formatSpeed(kbps: number): string {
  return kbps < 1_000 ? `${Math.round(kbps)} kbps` : `${Math.round(kbps / 100) / 10} Mbps`;
}

/** The word that goes with the colour, because colour never carries meaning alone. */
const OUTCOME_WORD: Record<Outcome, string> = {
  pass: "Ready",
  warn: "Check this",
  fail: "Problem",
  unknown: "Not checked",
};

function outcomeColour(outcome: Outcome): string {
  if (outcome === "pass") return "var(--ac-navy-500)";
  if (outcome === "fail") return "var(--ac-danger)";
  return "var(--ac-warn)";
}

function Row({ check }: { check: Check }) {
  return (
    <li
      className="flex flex-col gap-1 border-t py-3 sm:flex-row sm:items-baseline sm:gap-3"
      style={{ borderColor: "var(--ac-line)" }}
    >
      <span
        className="min-w-[7rem] text-[length:var(--ac-text-sm)] font-semibold"
        style={{ color: "var(--ac-ink)" }}
      >
        {check.label}
      </span>
      <span
        className="text-[length:var(--ac-text-xs)] font-semibold uppercase tracking-wide"
        style={{ color: outcomeColour(check.outcome) }}
      >
        {OUTCOME_WORD[check.outcome]}
      </span>
      <span className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
        {check.detail}
      </span>
    </li>
  );
}

function Picker({
  id,
  label,
  devices,
  value,
  onChange,
}: {
  id: string;
  label: string;
  devices: MediaDeviceInfo[];
  value: string | null;
  onChange: (deviceId: string) => void;
}) {
  // Nothing to choose between is not a choice worth showing.
  if (devices.length < 2) return null;

  return (
    <label className="flex flex-col gap-1" htmlFor={id}>
      <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        {label}
      </span>
      <select
        id={id}
        value={value ?? devices[0]?.deviceId ?? ""}
        onChange={(event) => onChange(event.target.value)}
        className="rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)]"
        style={{
          borderColor: "var(--ac-line-strong)",
          background: "var(--ac-surface)",
          color: "var(--ac-ink)",
          minHeight: 44,
        }}
      >
        {devices.map((device, index) => (
          <option key={device.deviceId || index} value={device.deviceId}>
            {device.label || `${label} ${index + 1}`}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * One of "How you go in": the state said in the word, as the bar's Mute and
 * Unmute say it. No pressed state on top: "Microphone off, not pressed" read
 * as a double negative, on the one switch that decides whether a room is heard.
 */
function Toggle({ on, label, icon, onClick }: { on: boolean; label: string; icon: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-11 items-center gap-2 rounded-[var(--ac-radius-sm)] border px-4 text-[length:var(--ac-text-sm)] font-semibold"
      style={{
        borderColor: on ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
        background: on ? "var(--ac-navy-500)" : "var(--ac-surface)",
        color: on ? "#fff" : "var(--ac-ink)",
      }}
    >
      {icon}
      {label}
    </button>
  );
}

export function Preflight({ onEnter, onDevices, onReport, role = "student", canPublish = true }: Props) {
  const [report, setReport] = useState<Report | null>(null);
  const [running, setRunning] = useState(true);
  const [cameraId, setCameraId] = useState<string | null>(null);
  const [microphoneId, setMicrophoneId] = useState<string | null>(null);
  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const live = useRef(true);
  /** Which run of the checks is the latest: an earlier one finishing late is stale. */
  const runs = useRef(0);
  /** Read once: a pre-flight never changes hands. */
  const who = useRef({ publish: canPublish, tutor: role === "tutor", speaks: role === "tutor" || role === "student" });
  /** The check's camera, open, until the self-view takes it over. */
  const handed = useRef<MediaStream | undefined>(undefined);
  const selfView = useRef<HTMLVideoElement | null>(null);
  const meter = useRef<HTMLDivElement | null>(null);

  /**
   * The callback lives in a ref so `check` can have no dependencies.
   *
   * The lead mounts this with an inline arrow, which is a new function on
   * every render. A `check` that depended on it would be a new function too,
   * the effect below would re-run, and the pre-flight would loop — asking for
   * the camera over and over.
   */
  const notify = useRef(onDevices);
  const reported = useRef(onReport);
  useEffect(() => {
    notify.current = onDevices;
    reported.current = onReport;
  }, [onDevices, onReport]);

  /**
   * Put a finished report on screen.
   *
   * Separated from the running of the checks so that the effect below can call
   * `runChecks().then(apply)` — the only shape `set-state-in-effect` accepts.
   * The rule is flow-insensitive: it flags ANY call to a function containing
   * `setState`, even when every one of them sits behind an `await`. Writing
   * the state inside a `.then()` callback is what tells it the writes happen
   * after the effect body has returned, which is also what is actually true.
   */
  const apply = useCallback((next: Awaited<ReturnType<typeof runChecks>>) => {
    /**
     * A remembered device is only honoured if it is still plugged in.
     *
     * `deviceId` is stable per browser profile, so a saved id for an unplugged
     * headset would silently select nothing at all.
     */
    const savedCamera = readStored(CAMERA_KEY);
    const savedMic = readStored(MIC_KEY);
    const camera =
      next.cameras.find((d) => d.deviceId === savedCamera)?.deviceId ??
      next.cameras[0]?.deviceId ??
      null;
    const mic =
      next.microphones.find((d) => d.deviceId === savedMic)?.deviceId ??
      next.microphones[0]?.deviceId ??
      null;

    /**
     * Nothing is offered for a device the check could not find, and a line
     * that cannot carry video starts the camera off — said beside the switch,
     * which still works. The check's camera stream waits for the self-view
     * only if there is going to be one.
     */
    const wanted = chosen(who.current);
    const camOnNow = wanted.camera && next.cameras.length > 0 && next.mode.video;
    stopTracks(handed.current);
    handed.current = camOnNow ? next.preview : undefined;
    if (!camOnNow) stopTracks(next.preview);

    setCameraId(camera);
    setMicrophoneId(mic);
    setMicOn(wanted.mic && next.microphones.length > 0);
    setCamOn(camOnNow);
    setReport(next);
    setRunning(false);
    reported.current?.({
      checks: next.checks.map(({ id, label, outcome, detail }) => ({ id, label, outcome, detail: detail.slice(0, 400) })),
      mode: next.mode.mode,
      belowSpeechFloor: next.belowSpeechFloor,
    });
  }, []);

  useEffect(() => {
    live.current = true;
    const run = ++runs.current;
    void runChecks(chosen(who.current).camera).then((next) => {
      // Unmounted while the probes were open, or overtaken by a later run:
      // nothing to show, and a camera kept open for the self-view goes back.
      if (live.current && run === runs.current) apply(next);
      else stopTracks(next.preview);
    });
    return () => {
      live.current = false;
    };
  }, [apply]);

  /** The "Check again" button: the only path that re-enters the running state. */
  const recheck = useCallback(() => {
    setRunning(true);
    const run = ++runs.current;
    void runChecks(chosen(who.current).camera).then((next) => {
      if (live.current && run === runs.current) apply(next);
      else stopTracks(next.preview);
    });
  }, [apply]);

  /**
   * The room is told the whole choice whenever any of it changes. The camera
   * switched on over a low-bandwidth recommendation brings video with it:
   * that is the person choosing to be seen.
   */
  useEffect(() => {
    if (!report) return;
    notify.current?.({ cameraId, microphoneId, micOn, camOn, video: report.mode.video || camOn });
  }, [report, cameraId, microphoneId, micOn, camOn]);

  const ready = report !== null && !running;

  /**
   * The self-view: the check's own stream when it is the camera chosen, so the
   * light does not blink off and on, and a new one for any other. Given back
   * when the camera is switched off, another is picked, the check runs again
   * or the screen is left.
   */
  useEffect(() => {
    const element = selfView.current;
    if (!ready || !camOn || !element) return;
    let stream: MediaStream | undefined = handed.current;
    handed.current = undefined;
    const track = stream?.getVideoTracks()[0];
    if (track?.readyState !== "live" || (cameraId && track.getSettings().deviceId !== cameraId)) {
      stopTracks(stream);
      stream = undefined;
    }
    let gone = false;
    const show = (opened: MediaStream) => {
      stream = opened;
      element.srcObject = opened;
    };
    if (stream) show(stream);
    else {
      void navigator.mediaDevices
        ?.getUserMedia({ video: cameraId ? { deviceId: { exact: cameraId } } : true })
        .then((opened) => (gone ? stopTracks(opened) : show(opened)))
        .catch(() => {});
    }
    return () => {
      gone = true;
      stopTracks(stream);
      element.srcObject = null;
    };
  }, [ready, camOn, cameraId]);

  /**
   * The level meter, drawn from the animation frame straight onto the bar and
   * its `aria-valuenow`. Never through state: sixty renders a second of this
   * whole form to move one bar would be the lag the meter is meant to show
   * is absent.
   */
  useEffect(() => {
    const box = meter.current;
    const bar = box?.firstElementChild as HTMLElement | null | undefined;
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!ready || !micOn || !box || !bar || !Ctor || !navigator.mediaDevices?.getUserMedia) return;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let frame = 0;
    let gone = false;
    // A page opened from a link can hold a new context until it is touched,
    // and the first touch is usually on this form.
    const wake = () => void context?.resume().catch(() => {});
    document.addEventListener("pointerdown", wake);
    void navigator.mediaDevices
      .getUserMedia({ audio: microphoneId ? { deviceId: { exact: microphoneId } } : true })
      .then((opened) => {
        stream = opened;
        if (gone) return stopTracks(opened);
        context = new Ctor();
        wake();
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        context.createMediaStreamSource(opened).connect(analyser);
        const samples = new Float32Array(analyser.fftSize);
        let level = 0;
        let said = 0;
        const draw = () => {
          analyser.getFloatTimeDomainData(samples);
          // A square root, so a speaking voice fills most of the bar, and a
          // slow fall, so it reads as a level rather than a flicker.
          level = Math.max(Math.sqrt(peakOf(samples)), level * 0.92);
          bar.style.transform = `scaleX(${level})`;
          const now = Math.round(level * 100);
          if (now !== said) box.setAttribute("aria-valuenow", String((said = now)));
          frame = requestAnimationFrame(draw);
        };
        frame = requestAnimationFrame(draw);
      })
      .catch(() => {});
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", wake);
      stopTracks(stream);
      void context?.close().catch(() => {});
    };
  }, [ready, micOn, microphoneId]);

  const pickCamera = (deviceId: string) => {
    setCameraId(deviceId);
    writeStored(CAMERA_KEY, deviceId);
  };

  const pickMicrophone = (deviceId: string) => {
    setMicrophoneId(deviceId);
    writeStored(MIC_KEY, deviceId);
  };

  const flipMic = () => {
    setMicOn(!micOn);
    writeStored(MIC_ON_KEY, micOn ? "off" : "on");
  };

  const flipCamera = () => {
    setCamOn(!camOn);
    writeStored(CAMERA_ON_KEY, camOn ? "off" : "on");
  };

  /** The camera switched on over the line's advice: video comes back, and the label says so. */
  const videoAnyway = report !== null && !report.mode.video && camOn;

  return (
    <section
      className="mx-auto w-full max-w-2xl rounded-[var(--ac-radius)] border p-4"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
      aria-labelledby="preflight-heading"
    >
      <h2
        id="preflight-heading"
        className="text-[length:var(--ac-text-base)] font-semibold"
        style={{ color: "var(--ac-ink)" }}
      >
        Before you go in
      </h2>
      <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
        Camera, microphone and connection. Takes a few seconds.
      </p>

      {running && !report ? (
        <p
          role="status"
          className="mt-4 text-[length:var(--ac-text-sm)]"
          style={{ color: "var(--ac-ink-3)" }}
        >
          Checking your camera, microphone and connection…
        </p>
      ) : (
        <>
          <ul className="mt-3" role="status">
            {(report?.checks ?? []).map((item) => (
              <Row key={item.id} check={item} />
            ))}
          </ul>

          {report ? (
            /* Never a silent downgrade: the mode we chose is said in words,
               and said more loudly when we chose it rather than the student. */
            <p
              className="mt-3 rounded-[var(--ac-radius-sm)] border p-3 text-[length:var(--ac-text-sm)]"
              style={{
                borderColor: report.mode.automatic && !videoAnyway ? "var(--ac-warn)" : "var(--ac-line)",
                background: report.mode.automatic && !videoAnyway ? "var(--ac-warn-50)" : "var(--ac-surface-2)",
                color: "var(--ac-ink)",
              }}
            >
              {videoAnyway
                ? "Video is on because you turned your camera on. If the lesson stutters, switch to low-bandwidth mode from the classroom bar."
                : report.mode.label}
            </p>
          ) : null}

          <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            A browser cannot measure upload speed, so this grades what it could measure and
            nothing else. On mobile data your upload is usually the tighter of the two.
          </p>

          {(report?.cameras.length ?? 0) > 1 || (report?.microphones.length ?? 0) > 1 ? (
            <div
              className="mt-3 grid gap-3 rounded-[var(--ac-radius-sm)] border p-3 sm:grid-cols-2"
              style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
            >
              <Picker
                id="preflight-camera"
                label="Camera"
                devices={report?.cameras ?? []}
                value={cameraId}
                onChange={pickCamera}
              />
              <Picker
                id="preflight-microphone"
                label="Microphone"
                devices={report?.microphones ?? []}
                value={microphoneId}
                onChange={pickMicrophone}
              />
            </div>
          ) : null}

          {/* What is on as the room opens, so being heard is not three more
              presses inside it. Only for a device the check found, and never
              for a seat that cannot publish. */}
          {report && canPublish && (report.microphones.length > 0 || report.cameras.length > 0) ? (
            <div
              className="mt-3 flex flex-col gap-3 rounded-[var(--ac-radius-sm)] border p-3"
              style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
            >
              <h3 className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink)" }}>
                How you go in
              </h3>
              <div className="flex flex-wrap gap-2">
                {report.microphones.length > 0 && (
                  <Toggle
                    on={micOn}
                    onClick={flipMic}
                    label={micOn ? "Microphone on" : "Microphone off"}
                    icon={micOn ? <Mic aria-hidden size={16} /> : <MicOff aria-hidden size={16} />}
                  />
                )}
                {report.cameras.length > 0 && (
                  <Toggle
                    on={camOn}
                    onClick={flipCamera}
                    label={camOn ? "Camera on" : "Camera off"}
                    icon={camOn ? <Video aria-hidden size={16} /> : <VideoOff aria-hidden size={16} />}
                  />
                )}
              </div>
              {!report.mode.video && !camOn && report.cameras.length > 0 && (
                <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                  Your connection is weak, so the camera starts off. You can still turn it on.
                </p>
              )}
              {ready && micOn && (
                <div
                  ref={meter}
                  role="meter"
                  aria-label="Microphone level"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={0}
                  className="h-2 w-full max-w-sm overflow-hidden rounded-full"
                  style={{ background: "var(--ac-line)" }}
                >
                  <div
                    className="h-full w-full origin-left rounded-full"
                    style={{ background: "var(--ac-navy-500)", transform: "scaleX(0)" }}
                  />
                </div>
              )}
              {/* Mirrored, as every self-view is: a picture that moves the
                  wrong way when you lean feels broken. */}
              {ready && camOn && (
                <div
                  className="aspect-video w-full max-w-sm overflow-hidden rounded-[var(--ac-radius-sm)]"
                  style={{ background: "var(--ac-surface)" }}
                >
                  <video
                    ref={selfView}
                    autoPlay
                    muted
                    playsInline
                    aria-label="Your camera"
                    className="h-full w-full scale-x-[-1] object-cover"
                  />
                </div>
              )}
            </div>
          ) : null}

          {report?.belowSpeechFloor ? (
            <p
              role="alert"
              className="mt-3 rounded-[var(--ac-radius-sm)] border p-3 text-[length:var(--ac-text-sm)]"
              style={{
                borderColor: "var(--ac-warn)",
                background: "var(--ac-warn-50)",
                color: "var(--ac-ink)",
              }}
            >
              <strong>Going in now will not work.</strong> Nobody will hear you and you will not
              hear them, so there is nothing to be gained by starting.
            </p>
          ) : null}

          <div className="mt-4 flex flex-wrap gap-2">
            {/* The primary action swaps when the connection cannot carry speech:
                fixing it is the only useful thing to do, so it is the button
                under the thumb. Going in is still available, and still says
                what it is. */}
            {report?.belowSpeechFloor ? (
              <>
                <button
                  type="button"
                  onClick={recheck}
                  disabled={running}
                  className="rounded-[var(--ac-radius-sm)] border px-4 text-[length:var(--ac-text-sm)] font-semibold disabled:opacity-40"
                  style={{
                    borderColor: "var(--ac-navy-500)",
                    background: "var(--ac-navy-500)",
                    color: "#fff",
                    minHeight: 44,
                  }}
                >
                  {running ? "Checking…" : "Check again"}
                </button>
                <button
                  type="button"
                  onClick={() => onEnter?.()}
                  className="rounded-[var(--ac-radius-sm)] border px-4 text-[length:var(--ac-text-sm)] font-semibold"
                  style={{
                    borderColor: "var(--ac-line-strong)",
                    background: "var(--ac-surface)",
                    color: "var(--ac-ink)",
                    minHeight: 44,
                  }}
                >
                  Go in anyway
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onEnter?.()}
                  disabled={running}
                  className="rounded-[var(--ac-radius-sm)] border px-4 text-[length:var(--ac-text-sm)] font-semibold disabled:opacity-40"
                  style={{
                    borderColor: "var(--ac-navy-500)",
                    background: "var(--ac-navy-500)",
                    color: "#fff",
                    minHeight: 44,
                  }}
                >
                  Go in
                </button>
                <button
                  type="button"
                  onClick={recheck}
                  disabled={running}
                  className="rounded-[var(--ac-radius-sm)] border px-4 text-[length:var(--ac-text-sm)] font-semibold disabled:opacity-40"
                  style={{
                    borderColor: "var(--ac-line-strong)",
                    background: "var(--ac-surface)",
                    color: "var(--ac-ink)",
                    minHeight: 44,
                  }}
                >
                  {running ? "Checking…" : "Check again"}
                </button>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}
