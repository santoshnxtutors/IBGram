import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FAIR_KBPS,
  FAIR_LOSS_PCT,
  FAIR_RTT_MS,
  GOOD_KBPS,
  GOOD_LOSS_PCT,
  GOOD_RTT_MS,
  MIN_CAMERA_FRAMES,
  MIN_MIC_LEVEL,
  RECONNECT_DELAYS_MS,
  RECONNECT_WINDOW_MS,
  USABLE_KBPS,
  gradeBandwidth,
  gradeDevices,
  recommendedMode,
  reconnectPlan,
  type BandwidthProbe,
  type DeviceProbe,
} from "../preflight";

/**
 * The pre-flight screen, which every lesson passes through.
 *
 * Boundary-first: a grade function whose thresholds are never tested at the
 * threshold is a function nobody has checked, and these particular thresholds
 * decide whether a student is told they will see faces.
 */

function devices(over: Partial<DeviceProbe> = {}): DeviceProbe {
  return { hasCamera: true, hasMic: true, micLevel: 0.4, cameraFrames: 30, ...over };
}

function link(over: Partial<BandwidthProbe> = {}): BandwidthProbe {
  return { downKbps: 5_000, upKbps: 5_000, rttMs: 40, lossPct: 0, ...over };
}

describe("gradeDevices", () => {
  it("passes working hardware", () => {
    const report = gradeDevices(devices());
    expect(report.mic.verdict).toBe("ok");
    expect(report.camera.verdict).toBe("ok");
    expect(report.mic.mustFix).toBe(false);
  });

  it("separates a missing microphone from a silent one, because the fix differs", () => {
    const missing = gradeDevices(devices({ hasMic: false, micLevel: null }));
    const silent = gradeDevices(devices({ micLevel: 0 }));

    expect(missing.mic.verdict).toBe("not-found");
    expect(silent.mic.verdict).toBe("silent");
    expect(missing.mic.message).not.toBe(silent.mic.message);
    // The commonest real cause of "not found" is a dismissed permission
    // prompt, so the copy has to mention it or the student hunts a fault
    // that does not exist.
    expect(missing.mic.message).toMatch(/Allow/);
    expect(silent.mic.message).toMatch(/muted/i);
  });

  it("does not call an unmeasured microphone silent", () => {
    // No probe ran. Accusing the hardware here is the fabrication rule applied
    // to a device: a false "your mic is broken" costs the student the lesson.
    for (const level of [undefined, null, Number.NaN]) {
      expect(gradeDevices(devices({ micLevel: level })).mic.verdict).toBe("unmeasured");
    }
  });

  it("treats a level exactly on the threshold as heard", () => {
    expect(gradeDevices(devices({ micLevel: MIN_MIC_LEVEL })).mic.verdict).toBe("ok");
    expect(gradeDevices(devices({ micLevel: MIN_MIC_LEVEL - 0.001 })).mic.verdict).toBe("silent");
  });

  it("does not fail a quiet student", () => {
    // Room noise floors around 0.01; a soft voice still clears the threshold
    // several times over. 0.06 must not read as silence.
    expect(gradeDevices(devices({ micLevel: 0.06 })).mic.verdict).toBe("ok");
  });

  it("treats the camera frame floor as inclusive", () => {
    expect(gradeDevices(devices({ cameraFrames: MIN_CAMERA_FRAMES })).camera.verdict).toBe("ok");
    expect(gradeDevices(devices({ cameraFrames: MIN_CAMERA_FRAMES - 1 })).camera.verdict).toBe("silent");
  });

  it("calls an opened-but-frozen camera silent, not missing", () => {
    const report = gradeDevices(devices({ cameraFrames: 0 }));
    expect(report.camera.verdict).toBe("silent");
    expect(report.camera.message).toMatch(/other app/i);
  });

  it("makes a microphone problem worth stopping for and a camera problem not", () => {
    // A lesson without video is the product working as designed. A lesson
    // where the student cannot ask a question is a lesson they watched.
    const noMic = gradeDevices(devices({ hasMic: false }));
    const noCam = gradeDevices(devices({ hasCamera: false }));
    expect(noMic.mic.mustFix).toBe(true);
    expect(noCam.camera.mustFix).toBe(false);
    expect(gradeDevices(devices({ cameraFrames: 0 })).camera.mustFix).toBe(false);
  });

  it("tells a camera-less student they can still join", () => {
    expect(gradeDevices(devices({ hasCamera: false })).camera.message).toMatch(/still join/i);
  });
});

describe("gradeBandwidth", () => {
  it("grades a healthy line good and says so without hedging", () => {
    const report = gradeBandwidth(link());
    expect(report.grade).toBe("good");
    expect(report.limitedBy).toBeNull();
    expect(report.message).toMatch(/full lesson/i);
  });

  it("holds the download thresholds exactly", () => {
    expect(gradeBandwidth(link({ downKbps: GOOD_KBPS })).grade).toBe("good");
    expect(gradeBandwidth(link({ downKbps: GOOD_KBPS - 1 })).grade).toBe("fair");
    expect(gradeBandwidth(link({ downKbps: FAIR_KBPS })).grade).toBe("fair");
    expect(gradeBandwidth(link({ downKbps: FAIR_KBPS - 1 })).grade).toBe("poor");
  });

  it("holds the upload thresholds exactly", () => {
    expect(gradeBandwidth(link({ upKbps: GOOD_KBPS })).grade).toBe("good");
    expect(gradeBandwidth(link({ upKbps: GOOD_KBPS - 1 })).grade).toBe("fair");
    expect(gradeBandwidth(link({ upKbps: FAIR_KBPS })).grade).toBe("fair");
    expect(gradeBandwidth(link({ upKbps: FAIR_KBPS - 1 })).grade).toBe("poor");
  });

  it("holds the latency thresholds exactly, and the right way round", () => {
    // Higher is worse here — the commonest way to get a grade function
    // backwards is to reuse the throughput comparison for round-trip time.
    expect(gradeBandwidth(link({ rttMs: GOOD_RTT_MS })).grade).toBe("good");
    expect(gradeBandwidth(link({ rttMs: GOOD_RTT_MS + 1 })).grade).toBe("fair");
    expect(gradeBandwidth(link({ rttMs: FAIR_RTT_MS })).grade).toBe("fair");
    expect(gradeBandwidth(link({ rttMs: FAIR_RTT_MS + 1 })).grade).toBe("poor");
  });

  it("holds the loss thresholds exactly", () => {
    expect(gradeBandwidth(link({ lossPct: GOOD_LOSS_PCT })).grade).toBe("good");
    expect(gradeBandwidth(link({ lossPct: GOOD_LOSS_PCT + 0.1 })).grade).toBe("fair");
    expect(gradeBandwidth(link({ lossPct: FAIR_LOSS_PCT })).grade).toBe("fair");
    expect(gradeBandwidth(link({ lossPct: FAIR_LOSS_PCT + 0.1 })).grade).toBe("poor");
  });

  it("lets the worst signal win, so a fast line with heavy loss is not good", () => {
    // The scenario the whole "worst wins" rule exists for: a speed test says
    // 50 Mbps and the lesson is unlistenable.
    const report = gradeBandwidth(link({ downKbps: 50_000, upKbps: 50_000, lossPct: 12 }));
    expect(report.grade).toBe("poor");
    expect(report.limitedBy).toBe("loss");
    expect(report.message).toMatch(/dropping too much/i);
  });

  it("names latency as the limit when latency is the limit", () => {
    const report = gradeBandwidth(link({ rttMs: 220 }));
    expect(report.grade).toBe("fair");
    expect(report.limitedBy).toBe("latency");
    expect(report.message).toMatch(/slow to respond/i);
  });

  it("reports an unmeasurable connection as unknown, never as poor", () => {
    // Guessing poor takes video off a student whose line was never tested;
    // guessing good promises video that stutters. Neither is honest.
    const report = gradeBandwidth({});
    expect(report.grade).toBeNull();
    expect(report.limitedBy).toBeNull();
    expect(report.message).toMatch(/could not check/i);
  });

  it("ignores malformed readings instead of scoring them", () => {
    const report = gradeBandwidth({ downKbps: Number.NaN, upKbps: null, rttMs: Infinity, lossPct: 1 });
    // Only the loss figure was real, and it was good — so the verdict is good
    // on one signal rather than poor on three absent ones.
    expect(report.grade).toBe("good");
  });

  it("escalates the message below the speech floor, where no setting helps", () => {
    const report = gradeBandwidth(link({ downKbps: USABLE_KBPS - 1, upKbps: 50 }));
    expect(report.grade).toBe("poor");
    expect(report.message).toMatch(/too weak to carry speech/i);

    // Exactly on the floor is still poor, but it is the ordinary poor: audio
    // and the board do fit, so the sentence promises them.
    const onFloor = gradeBandwidth(link({ downKbps: USABLE_KBPS, upKbps: USABLE_KBPS }));
    expect(onFloor.grade).toBe("poor");
    expect(onFloor.message).toMatch(/audio and the board/i);
  });

  it("does not claim the speech floor is breached when download was never measured", () => {
    const report = gradeBandwidth({ upKbps: 40, rttMs: 900 });
    expect(report.grade).toBe("poor");
    expect(report.message).not.toMatch(/too weak to carry speech/i);
  });

  it("treats a zero reading as measured, because zero is a real answer", () => {
    expect(gradeBandwidth(link({ downKbps: 0 })).grade).toBe("poor");
    expect(gradeBandwidth(link({ lossPct: 0 })).grade).toBe("good");
  });
});

describe("recommendedMode", () => {
  it("drops a poor connection to audio and the board, and labels it", () => {
    const mode = recommendedMode("poor");
    expect(mode.mode).toBe("low-bandwidth");
    expect(mode.video).toBe(false);
    expect(mode.automatic).toBe(true);
    // S7: never a silent downgrade. The label is the whole requirement.
    expect(mode.label).toMatch(/low-bandwidth/i);
    expect(mode.label).toMatch(/turned this on for you/i);
  });

  it("keeps video on a fair connection and lets the live ladder shed layers", () => {
    const mode = recommendedMode("fair");
    expect(mode.mode).toBe("full");
    expect(mode.video).toBe(true);
    expect(mode.automatic).toBe(false);
    expect(mode.label).toMatch(/low-bandwidth mode/i);
  });

  it("leaves a good connection alone", () => {
    expect(recommendedMode("good")).toMatchObject({ mode: "full", video: true, automatic: false });
  });

  it("does not downgrade on no evidence", () => {
    // An unmeasured line starts in full mode: the SFU's simulcast will shed layers
    // within seconds if it really is bad, so a wrong guess costs nothing.
    expect(recommendedMode(null)).toMatchObject({ mode: "full", video: true });
  });

  it("never claims an automatic downgrade it did not make", () => {
    for (const grade of ["good", "fair", null] as const) {
      expect(recommendedMode(grade).automatic).toBe(false);
    }
  });
});

describe("reconnectPlan", () => {
  const dropped = new Date("2026-03-02T09:30:00.000Z");

  // The jitter's midpoint, so every step below is exactly the stated one.
  beforeEach(() => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("retries immediately on the first attempt", () => {
    // The common drop is a tunnel or a Wi-Fi handover and the socket is
    // usually back at once; a polite one-second wait costs lesson time.
    const plan = reconnectPlan({ droppedAt: dropped, now: dropped.getTime() + 200, attempts: 0 });
    expect(plan.action).toBe("retry");
    expect(plan.delayMs).toBe(0);
    expect(plan.attempt).toBe(1);
  });

  it("backs off in the stated order and then holds at the cap", () => {
    const delays = [0, 1, 2, 3, 4, 5, 6, 9].map(
      (attempts) => reconnectPlan({ droppedAt: dropped, now: dropped, attempts }).delayMs,
    );
    const cap = RECONNECT_DELAYS_MS[RECONNECT_DELAYS_MS.length - 1];
    expect(delays).toEqual([...RECONNECT_DELAYS_MS, cap, cap]);
  });

  it("spreads every wait after the first between half and one and a half times its step", () => {
    // Every lesson on an SFU that blips drops in the same second; without this
    // they would all knock again in the same second too.
    const random = vi.spyOn(Math, "random");
    for (const attempts of [1, 2, 3, 4, 5, 9]) {
      const step = RECONNECT_DELAYS_MS[Math.min(attempts, RECONNECT_DELAYS_MS.length - 1)];
      random.mockReturnValue(0);
      expect(reconnectPlan({ droppedAt: dropped, now: dropped, attempts }).delayMs).toBe(step / 2);
      random.mockReturnValue(0.999_999);
      const longest = reconnectPlan({ droppedAt: dropped, now: dropped, attempts }).delayMs;
      expect(longest).toBeGreaterThan(step);
      expect(longest).toBeLessThanOrEqual(step * 1.5);
    }
    // The first retry is still at once, whatever the dice say.
    expect(reconnectPlan({ droppedAt: dropped, now: dropped, attempts: 0 }).delayMs).toBe(0);
  });

  it("never asks for a second admission inside the lesson", () => {
    // The single most important reliability promise in S7: the admit is a
    // recorded lobby event, so it outlives the socket.
    for (const attempts of [0, 3, 9]) {
      const plan = reconnectPlan({ droppedAt: dropped, now: dropped.getTime() + 20_000, attempts });
      expect(plan.requiresAdmission).toBe(false);
    }
  });

  it("stops the silent loop at the window boundary", () => {
    const justInside = reconnectPlan({
      droppedAt: dropped,
      now: dropped.getTime() + RECONNECT_WINDOW_MS - 1,
      attempts: 4,
    });
    const onBoundary = reconnectPlan({
      droppedAt: dropped,
      now: dropped.getTime() + RECONNECT_WINDOW_MS,
      attempts: 4,
    });

    expect(justInside.action).toBe("retry");
    expect(onBoundary.action).toBe("stop");
    expect(onBoundary.delayMs).toBe(0);
    // Stopping the loop is not closing the room — the board is still there
    // and Rejoin has to stay on offer.
    expect(onBoundary.message).toMatch(/Rejoin/);
  });

  it("shows the waiting room when the admit record is gone, rather than looping", () => {
    const plan = reconnectPlan({
      droppedAt: dropped,
      now: dropped.getTime() + 5_000,
      attempts: 1,
      refusal: "waiting-for-admission",
    });
    expect(plan.action).toBe("wait");
    expect(plan.requiresAdmission).toBe(true);
    // tokens.ts owns this copy; duplicating it here would let the two drift.
    expect(plan.message).toMatch(/will let you in/i);
  });

  it("stops dead on a permanent refusal instead of retrying for two minutes", () => {
    for (const refusal of ["not-a-participant", "left-the-room", "room-ended", "too-late", "unknown-role"] as const) {
      const plan = reconnectPlan({ droppedAt: dropped, now: dropped.getTime() + 1_000, attempts: 0, refusal });
      expect(plan.action).toBe("stop");
      expect(plan.requiresAdmission).toBe(false);
      expect(plan.message.length).toBeGreaterThan(0);
    }
  });

  it("prefers the refusal over the window, so an expired loop still says why", () => {
    const plan = reconnectPlan({
      droppedAt: dropped,
      now: dropped.getTime() + RECONNECT_WINDOW_MS + 60_000,
      attempts: 20,
      refusal: "room-ended",
    });
    expect(plan.action).toBe("stop");
    expect(plan.message).toMatch(/ended by the tutor/i);
  });

  it("survives a clock running backwards", () => {
    // A phone whose clock corrects after a tunnel can put `now` before the
    // drop. A negative elapsed would read as "no time has passed" and the
    // loop would never expire.
    const plan = reconnectPlan({ droppedAt: dropped, now: dropped.getTime() - 60_000, attempts: 2 });
    expect(plan.elapsedMs).toBe(0);
    expect(plan.action).toBe("retry");
  });

  it("accepts a timestamp or a Date for either instant", () => {
    const a = reconnectPlan({ droppedAt: dropped, now: dropped.getTime() + 3_000, attempts: 2 });
    const b = reconnectPlan({ droppedAt: dropped.getTime(), now: new Date(dropped.getTime() + 3_000), attempts: 2 });
    expect(a).toEqual(b);
  });

  it("treats a malformed attempt count as the first attempt", () => {
    for (const attempts of [Number.NaN, -4, 0.4]) {
      expect(reconnectPlan({ droppedAt: dropped, now: dropped, attempts }).delayMs).toBe(0);
    }
    // ...but a fractional count above one still floors to a real step rather
    // than indexing the array with 2.7.
    expect(reconnectPlan({ droppedAt: dropped, now: dropped, attempts: 2.7 }).delayMs).toBe(
      RECONNECT_DELAYS_MS[2],
    );
  });
});

describe("the pre-flight as a whole", () => {
  it("tells an Indian mobile student exactly what they will get", () => {
    // The normal path, not the unhappy one: a phone on 4G in a crowded cell.
    const report = gradeBandwidth({ downKbps: 420, upKbps: 180, rttMs: 180, lossPct: 1.5 });
    expect(report.grade).toBe("poor"); // upload is the limit
    expect(report.limitedBy).toBe("upload");

    const mode = recommendedMode(report.grade);
    expect(mode.mode).toBe("low-bandwidth");
    expect(report.message).toMatch(/audio and the board, but not video/);
  });

  it("does not punish a measured-but-untested connection with a downgrade", () => {
    const report = gradeBandwidth({ rttMs: 90 });
    expect(report.grade).toBe("good");
    expect(recommendedMode(report.grade).video).toBe(true);
  });
});
