/**
 * The student's way into a lesson: devices, bandwidth, mode, and getting back
 * in after the line drops.
 *
 * Pure. No DOM, no `navigator`, no clock of its own — the browser measures,
 * this file judges. That split is the whole point: a verdict that only exists
 * inside a `getUserMedia` callback is a verdict nobody can test, and this is
 * the screen every single lesson passes through.
 *
 * ## Why a pre-flight exists at all
 *
 * Student plan S7: "Most students join on a phone on mobile data; this is the
 * normal path, not the unhappy one." Said before the lesson, *"your connection
 * will carry audio and the board, but not video"* is worth more than any
 * in-call indicator — because before the lesson the student can still move
 * rooms, switch to Wi-Fi, or accept the trade and get on with it.
 *
 * ## What is NOT here
 *
 * Picking a video layer once the lesson is running. That is the SFU's:
 * simulcast, `adaptiveStream` and `dynacast` (`newRoom` in the classroom)
 * choose from the SFU's own live bandwidth estimate, a measurement this file
 * could only guess at, and a second ladder guessing beside it would disagree
 * with it. This file answers what that estimate cannot: *is my hardware
 * actually working*, *which single sentence do I show*, *should the lesson
 * start without video*, and *what happens when the train goes into a tunnel*
 * — `reconnectPlan` paces LiveKit's own retries and the classroom's rejoin.
 */

import { JOIN_REFUSAL_MESSAGES, type JoinRefusal } from "@/lib/studio/tokens";

/* ------------------------------------------------------------------ *
 * time
 * ------------------------------------------------------------------ */

/**
 * `now` is always a parameter, so it arrives as whichever of the two shapes
 * the caller happens to hold. Normalised once, here.
 */
export type Instant = number | Date;

function ms(at: Instant): number {
  return at instanceof Date ? at.getTime() : at;
}

/** Rejects `undefined`, `NaN` and `Infinity` in one place. */
function measured(value: number | undefined | null): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/* ------------------------------------------------------------------ *
 * devices
 * ------------------------------------------------------------------ */

/**
 * Four verdicts, not two.
 *
 * `not-found` and `silent` are different problems with different fixes, and
 * telling a student "no camera found" while a camera is plainly attached is
 * how a support thread starts. On every browser, a denied permission makes
 * `enumerateDevices` stop reporting the device — so `not-found` is *usually*
 * a permission prompt that was dismissed, and its copy says so.
 *
 * `unmeasured` exists because of the no-fabrication rule. If the probe never
 * produced a level, the honest answer is "we did not hear anything yet", not
 * "your microphone is broken". A false accusation sends the student hunting a
 * fault that is not there, and they miss the lesson doing it.
 */
export type DeviceVerdict = "ok" | "not-found" | "silent" | "unmeasured";

export type DeviceCheck = {
  verdict: DeviceVerdict;
  /** Addressed to the student, in their words, naming the one next action. */
  message: string;
  /**
   * Worth stopping for.
   *
   * True for the microphone only. A lesson without video is the product
   * working as designed (low-bandwidth mode is a feature, not a fault); a
   * lesson where the student cannot ask a question is a lesson they watched.
   * Never a hard block either way — refusing entry on a probe would strand
   * somebody who could have joined and typed in the chat.
   */
  mustFix: boolean;
};

export type DeviceReport = { camera: DeviceCheck; mic: DeviceCheck };

export type DeviceProbe = {
  /** A camera was enumerated AND opened. */
  hasCamera: boolean;
  hasMic: boolean;
  /**
   * Peak input level over the probe window, 0–1.
   *
   * `undefined` when the probe did not run or produced nothing — see
   * `unmeasured`.
   */
  micLevel?: number | null;
  /** Decoded frames seen during the probe window. */
  cameraFrames?: number | null;
};

/**
 * Silence, and the threshold for it.
 *
 * An idle room floor registers around 0.01 on a normalised peak meter — fan
 * noise, traffic, the microphone's own self-noise. Anything the student
 * actually says clears 0.05 comfortably. 0.02 sits above the floor and well
 * below speech, so it separates "muted or no permission" from "quiet student"
 * without calling a soft voice broken.
 */
export const MIN_MIC_LEVEL = 0.02;

/**
 * One frame then a freeze is not a working camera.
 *
 * A probe of even a second at 10fps delivers ten frames, so three is a floor
 * that only a camera another app is holding — or a lens under a case flap —
 * fails to clear.
 */
export const MIN_CAMERA_FRAMES = 3;

export function gradeDevices(probe: DeviceProbe): DeviceReport {
  return { camera: gradeCamera(probe), mic: gradeMic(probe) };
}

function gradeMic(probe: DeviceProbe): DeviceCheck {
  if (!probe.hasMic) {
    return {
      verdict: "not-found",
      message:
        "We cannot see a microphone. If your browser asked for permission, choose Allow — a blocked microphone looks exactly like a missing one.",
      mustFix: true,
    };
  }
  if (!measured(probe.micLevel)) {
    return {
      verdict: "unmeasured",
      message: "Say something so we can check your microphone is being heard.",
      mustFix: true,
    };
  }
  // >= so a level sitting exactly on the threshold counts as heard.
  if (probe.micLevel >= MIN_MIC_LEVEL) {
    return { verdict: "ok", message: "We can hear you.", mustFix: false };
  }
  return {
    verdict: "silent",
    message:
      "Your microphone is found but silent. Check it is not muted — on a phone that is often the side switch or a headset button.",
    mustFix: true,
  };
}

function gradeCamera(probe: DeviceProbe): DeviceCheck {
  if (!probe.hasCamera) {
    return {
      verdict: "not-found",
      message:
        "We cannot see a camera. If your browser asked for permission, choose Allow. You can still join without one — the board matters more than faces.",
      mustFix: false,
    };
  }
  if (!measured(probe.cameraFrames)) {
    return {
      verdict: "unmeasured",
      message: "We have not had a picture from your camera yet.",
      mustFix: false,
    };
  }
  if (probe.cameraFrames >= MIN_CAMERA_FRAMES) {
    return { verdict: "ok", message: "Your camera is working.", mustFix: false };
  }
  return {
    verdict: "silent",
    message:
      "Your camera is found but sending no picture. Close any other app using it, and check nothing is covering the lens.",
    mustFix: false,
  };
}

/* ------------------------------------------------------------------ *
 * bandwidth
 * ------------------------------------------------------------------ */

/**
 * Same three words the console grades rooms by.
 *
 * `src/lib/studio/health.ts` exports an identical union, but that module opens
 * with `import "server-only"` because it talks to Postgres and the SFU — so
 * importing the type from there would make this file, and every unit test of
 * it, unloadable outside a request. Declared again on purpose; the duplication
 * is three words and the alternative is a server boundary in a pure module.
 */
export const BANDWIDTH_GRADES = ["good", "fair", "poor"] as const;
export type Grade = (typeof BANDWIDTH_GRADES)[number];

/**
 * The thresholds, and what actually breaks at each.
 *
 * Costs are §5.7.1's measured figures: Opus speech ~40 kbps, the simulcast
 * layers 150 / 500 / 1500 kbps, and a quarter of the estimate held back
 * because an estimate is a recent average and the moment that matters is the
 * burst. The board adds ~30 kbps — strokes are a few hundred bytes each, and a
 * minute of continuous drawing does not reach that.
 *
 * A 1:1 lesson with a shared board therefore needs, before headroom:
 *
 *   audio + board               =  70 kbps  → /0.75 ≈  95  → floor 100
 *   audio + board + low video   = 220 kbps  → /0.75 ≈ 293  → fair  300
 *   audio + board + 500k video  = 570 kbps  → /0.75 ≈ 760  → good  800
 *
 * Upstream lands on the same two numbers: the student publishes one stream and
 * receives the board, so 300 carries a low layer out and 800 a middle one. One
 * pair of thresholds instead of two tables.
 *
 * Below 100 kbps down, speech itself starts breaking up and the fix is not a
 * setting — it is moving, or switching network.
 */
export const GOOD_KBPS = 800;
export const FAIR_KBPS = 300;
export const USABLE_KBPS = 100;

/**
 * Round trip, not one way.
 *
 * ITU-T G.114 puts 150 ms *one way* as the limit for conversation that feels
 * natural, so 300 ms RTT is where a student and tutor begin talking over each
 * other and a finger stroke lands visibly after the finger. Under 150 ms RTT a
 * student can interrupt to ask something, which is the behaviour the whole
 * product is trying to buy.
 */
export const GOOD_RTT_MS = 150;
export const FAIR_RTT_MS = 300;

/**
 * Loss hurts long before the throughput number moves.
 *
 * Opus in-band FEC plus packet-loss concealment hides a couple of percent
 * inaudibly. Past 5% whole syllables drop and the board's resend queue grows,
 * so a stroke arrives a second late — which is why a 50 Mbps link at 12% loss
 * is a *poor* connection however impressive the speed test looked.
 */
export const GOOD_LOSS_PCT = 2;
export const FAIR_LOSS_PCT = 5;

/** Which measurement held the grade down. Drives the sentence shown. */
export type LimitingSignal = "download" | "upload" | "latency" | "loss";

export type BandwidthProbe = {
  downKbps?: number | null;
  upKbps?: number | null;
  rttMs?: number | null;
  lossPct?: number | null;
};

export type BandwidthReport = {
  /**
   * `null` when the probe produced nothing usable.
   *
   * Not "poor". Guessing poor would push a student on a perfectly good line
   * into a video-less lesson; guessing good would promise video that stutters.
   * The caller renders "we could not check your connection" and lets them in.
   */
  grade: Grade | null;
  /** `null` alongside a `null` grade, and when everything is good. */
  limitedBy: LimitingSignal | null;
  message: string;
};

/** Worst wins: a chain is as strong as its weakest measurement. */
const RANK: Record<Grade, number> = { good: 0, fair: 1, poor: 2 };

function gradeOf(value: number, good: number, fair: number, higherIsBetter: boolean): Grade {
  if (higherIsBetter) {
    if (value >= good) return "good";
    return value >= fair ? "fair" : "poor";
  }
  if (value <= good) return "good";
  return value <= fair ? "fair" : "poor";
}

export function gradeBandwidth(probe: BandwidthProbe): BandwidthReport {
  const signals: { signal: LimitingSignal; grade: Grade }[] = [];

  if (measured(probe.downKbps)) {
    signals.push({ signal: "download", grade: gradeOf(probe.downKbps, GOOD_KBPS, FAIR_KBPS, true) });
  }
  if (measured(probe.upKbps)) {
    signals.push({ signal: "upload", grade: gradeOf(probe.upKbps, GOOD_KBPS, FAIR_KBPS, true) });
  }
  if (measured(probe.rttMs)) {
    signals.push({ signal: "latency", grade: gradeOf(probe.rttMs, GOOD_RTT_MS, FAIR_RTT_MS, false) });
  }
  if (measured(probe.lossPct)) {
    signals.push({ signal: "loss", grade: gradeOf(probe.lossPct, GOOD_LOSS_PCT, FAIR_LOSS_PCT, false) });
  }

  if (signals.length === 0) {
    return {
      grade: null,
      limitedBy: null,
      message: "We could not check your connection. You can still join — tell us if the lesson is rough.",
    };
  }

  /**
   * Below the speech floor there is nothing left to trade away, so it is
   * reported separately from the ordinary "poor". Checked after the signal
   * loop so a missing download reading cannot trip it.
   */
  const belowSpeechFloor = measured(probe.downKbps) && probe.downKbps < USABLE_KBPS;

  // First worst wins, and the order signals were pushed in is the order the
  // student can act on: their own line before the round trip before loss.
  let worst = signals[0];
  for (const candidate of signals) {
    if (RANK[candidate.grade] > RANK[worst.grade]) worst = candidate;
  }

  const limitedBy = worst.grade === "good" ? null : worst.signal;
  return {
    grade: worst.grade,
    limitedBy,
    message: bandwidthMessage(worst.grade, limitedBy, belowSpeechFloor),
  };
}

function bandwidthMessage(grade: Grade, limitedBy: LimitingSignal | null, belowSpeechFloor: boolean): string {
  if (grade === "good") return "Your connection will carry the full lesson.";

  if (grade === "fair") {
    if (limitedBy === "latency") {
      return "Your connection is slow to respond, so there may be a short delay before you are heard. Audio and the board are fine.";
    }
    if (limitedBy === "loss") {
      return "Your connection is dropping some data, so video may stutter. Audio and the board are fine.";
    }
    return "Your connection is tight, so video will be low quality. Audio and the board are unaffected.";
  }

  if (belowSpeechFloor) {
    return "Your connection is too weak to carry speech reliably. Move closer to the router, or try mobile data before the lesson starts.";
  }
  if (limitedBy === "loss") {
    return "Your connection is dropping too much data for video. We will use audio and the board, which hold up far better on a shaky line.";
  }
  /**
   * A long round trip is not a narrow pipe, and must not be described as one.
   *
   * The sentence below promises audio and the board instead of video, which is
   * what we will do either way — but offered as the reason, it sends somebody
   * with a fast, laggy line to a speed test that will tell them nothing is
   * wrong. Named for what it is, the fix is a different one: a nearer network,
   * or accepting the delay.
   */
  if (limitedBy === "latency") {
    return "Your connection takes too long to answer, so you and your tutor will talk over each other. We will use audio and the board, which cope with a laggy line far better than video does.";
  }
  return "Your connection will carry audio and the board, but not video. The lesson works — you just will not see faces.";
}

/* ------------------------------------------------------------------ *
 * mode
 * ------------------------------------------------------------------ */

/**
 * Two modes, because the plan names two.
 *
 * `full` still adapts once the lesson starts — the SFU picks the simulcast
 * layer from its live estimate, so a *fair* connection gets a low layer
 * rather than its own mode. Inventing a third name here would put two
 * ladders in the product that could disagree about the same connection.
 */
export type StudioMode = "full" | "low-bandwidth";

export type ModeRecommendation = {
  mode: StudioMode;
  /** Video off in low-bandwidth mode. Audio and the board always stay on. */
  video: boolean;
  /**
   * We chose this, the student did not.
   *
   * S7: low-bandwidth mode is "chosen deliberately or entered automatically,
   * and labelled either way. Never a silent downgrade." This flag is what the
   * label is built from, so the UI cannot forget to say it.
   */
  automatic: boolean;
  label: string;
};

export function recommendedMode(grade: Grade | null): ModeRecommendation {
  if (grade === "poor") {
    return {
      mode: "low-bandwidth",
      video: false,
      automatic: true,
      label: "Low-bandwidth mode — audio and the board, no camera video. We turned this on for you; switch it off from the classroom bar any time.",
    };
  }

  /**
   * An unmeasured connection starts in full mode on purpose.
   *
   * Downgrading on no evidence is the fabrication rule applied to a setting:
   * it would take video away from a student whose line was never tested, and
   * the SFU's simulcast will drop the layers within seconds if the line
   * really is bad. A wrong guess costs the student nothing that way.
   */
  if (grade === "fair") {
    return {
      mode: "full",
      video: true,
      automatic: false,
      label: "Video is on at lower quality. If the lesson feels rough, switch to low-bandwidth mode.",
    };
  }

  return { mode: "full", video: true, automatic: false, label: "Video is on." };
}

/* ------------------------------------------------------------------ *
 * reconnecting
 * ------------------------------------------------------------------ */

/**
 * Backoff, in order. The last value repeats as the cap.
 *
 * The first retry is immediate, which is not an oversight: the common drop is
 * a Wi-Fi-to-mobile handover or a tunnel, and the socket usually comes back
 * at once. Waiting a polite second there costs the student a second of the
 * lesson for nothing. The steps grow because a drop that survives four
 * seconds is an outage, and hammering an outage neither fixes it nor keeps
 * the phone's radio warm.
 *
 * Every wait after the first is jittered, half to one and a half times the
 * step (`reconnectPlan`). When the SFU blips, every lesson on it drops in the
 * same second, and without jitter every one of them knocks again in the same
 * second too — the server that comes back is met by the herd it caused.
 */
export const RECONNECT_DELAYS_MS = [0, 1_000, 2_000, 4_000, 8_000, 15_000] as const;

/**
 * How long we keep trying before handing the student a button.
 *
 * Two minutes. Beyond that an automatic spinner is a lie about what is
 * happening — the room may well still be open (`GRACE_MINUTES_AFTER` is 15),
 * so "Rejoin" has to stay available; what stops is the silent loop, because a
 * student watching a spinner for ten minutes assumes the product is broken
 * and goes to find the Meet link.
 */
export const RECONNECT_WINDOW_MS = 120_000;

export type ReconnectAction =
  /** Keep the loop going; try again after `delayMs`. */
  | "retry"
  /** Stop the loop and show the waiting room — admission has to be granted again. */
  | "wait"
  /** Stop the loop and show `message` with a manual Rejoin. */
  | "stop";

export type ReconnectPlan = {
  action: ReconnectAction;
  /** 0 for anything other than `retry`. Jittered — see `RECONNECT_DELAYS_MS`. */
  delayMs: number;
  /** The 1-based attempt this plan describes. */
  attempt: number;
  /** Since `droppedAt`, clamped at 0. */
  elapsedMs: number;
  /**
   * Does getting back in need the tutor to admit them a second time?
   *
   * No — and this is the reliability promise S7 calls the most important one
   * in the product. The admit is recorded as a lobby event
   * (`ADMIT_KIND` in `src/lib/studio/lobby.ts`), `admittedTo` in
   * `src/lib/studio/admission.ts` reads the newest record about the person
   * rather than tracking a live connection, and `decideJoin` in
   * `src/lib/studio/tokens.ts` is given that answer. So the admission
   * outlives the socket: a student whose train enters a tunnel rejoins on a
   * fresh token without the tutor touching anything, and `joinStudio` counts
   * it as a rejoin rather than a new participant.
   *
   * It flips to `true` only when the gate itself says so — a
   * `waiting-for-admission` refusal on the rejoin means the admit record is
   * gone, and the only honest thing to show then is the waiting room.
   */
  requiresAdmission: boolean;
  message: string;
};

export type ReconnectInput = {
  droppedAt: Instant;
  now: Instant;
  /** Attempts already made since the drop. 0 on the first plan. */
  attempts: number;
  /**
   * What the gate said, if a rejoin was attempted and refused.
   *
   * Without this the client retries a permanent refusal forever: a student who
   * was removed, or whose class has ended, would sit in a loop being told
   * nothing. The plan's `message` for a refusal is `tokens.ts`'s copy, for a
   * caller with nothing better. The classroom has better — `joinStudio`'s own
   * sentence, the one the join screen shows — and puts that on screen instead,
   * so getting back in and coming in afresh say the same thing.
   */
  refusal?: JoinRefusal;
};

export function reconnectPlan(input: ReconnectInput): ReconnectPlan {
  const attempts = measured(input.attempts) ? Math.max(0, Math.floor(input.attempts)) : 0;
  const attempt = attempts + 1;

  // Clock skew between the drop and now would otherwise produce a negative
  // elapsed, which reads as "no time has passed" and never expires.
  const elapsedMs = Math.max(0, ms(input.now) - ms(input.droppedAt));

  const base = { attempt, elapsedMs, delayMs: 0 };

  if (input.refusal === "waiting-for-admission") {
    return {
      ...base,
      action: "wait",
      requiresAdmission: true,
      message: JOIN_REFUSAL_MESSAGES["waiting-for-admission"],
    };
  }

  /**
   * Every other refusal is permanent for this room, so the loop stops and the
   * student is told why. Listed by the gate's own reason rather than by a
   * message test, for the same reason Prisma errors are matched by code.
   */
  if (input.refusal) {
    return { ...base, action: "stop", requiresAdmission: false, message: JOIN_REFUSAL_MESSAGES[input.refusal] };
  }

  if (elapsedMs >= RECONNECT_WINDOW_MS) {
    return {
      ...base,
      action: "stop",
      requiresAdmission: false,
      message: "We could not get you back in. Tap Rejoin to try again — your board and chat are still there.",
    };
  }

  // The first step is 0, so the immediate retry stays immediate.
  const step = RECONNECT_DELAYS_MS[Math.min(attempts, RECONNECT_DELAYS_MS.length - 1)];
  const delayMs = Math.round(step * (0.5 + Math.random()));
  return {
    ...base,
    action: "retry",
    delayMs,
    requiresAdmission: false,
    message: "Connection lost. Getting you back into the lesson — you will not lose the board.",
  };
}
