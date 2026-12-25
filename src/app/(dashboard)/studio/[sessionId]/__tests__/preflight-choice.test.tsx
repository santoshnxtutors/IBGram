import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Preflight, type PreflightDevices } from "../Preflight";

/**
 * "How you go in": the two switches, the picture and the level beside them,
 * and the choice the room is handed.
 *
 * jsdom has no camera or microphone, so a fake pair stands in. Every stream it
 * opens is kept here, so a test can see which ones were given back — a camera
 * light left on after the switch says off is the failure that matters most.
 */

/** 85 KB, close to the real probe file. */
const PROBE_BYTES = 85_000;
/** The probe holds the camera this long before it counts frames. */
const SLOW = { timeout: 5_000 };

const DEVICES = [
  { kind: "audioinput", deviceId: "mic-1", label: "Built-in microphone", groupId: "g" },
  { kind: "videoinput", deviceId: "cam-1", label: "Front camera", groupId: "g" },
];

type Opened = { constraints: MediaStreamConstraints; stream: MediaStream; track: { readyState: string } };
let opened: Opened[];
const cameras = () => opened.filter((one) => one.constraints.video);

function open(constraints: MediaStreamConstraints): MediaStream {
  const kind = constraints.video ? "video" : "audio";
  const asked = constraints[kind];
  const deviceId = (typeof asked === "object" && (asked.deviceId as { exact?: string } | undefined)?.exact) || `${kind === "video" ? "cam" : "mic"}-1`;
  const track = {
    kind,
    readyState: "live",
    stop() {
      track.readyState = "ended";
    },
    getSettings: () => ({ deviceId }),
  };
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => (kind === "video" ? [track] : []),
    getAudioTracks: () => (kind === "audio" ? [track] : []),
  } as unknown as MediaStream;
  opened.push({ constraints, stream, track });
  return stream;
}

beforeEach(() => {
  opened = [];
  localStorage.clear();
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async (constraints: MediaStreamConstraints) => open(constraints)), enumerateDevices: async () => DEVICES },
  });
  // jsdom implements no playback, and the camera probe plays what it opened.
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(PROBE_BYTES))));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "mediaDevices");
});

describe("the first time through", () => {
  it("starts a student heard and not seen, and gives the check's camera back", async () => {
    const onDevices = vi.fn<(devices: PreflightDevices) => void>();
    render(<Preflight role="student" onDevices={onDevices} />);

    expect(await screen.findByRole("button", { name: "Microphone on" }, SLOW)).toBeInTheDocument();
    // The word is the state, as on the bar's Mute and Unmute: "off, not pressed" read as a double negative.
    expect(screen.getByRole("button", { name: "Camera off" })).not.toHaveAttribute("aria-pressed");
    await waitFor(() => expect(onDevices).toHaveBeenLastCalledWith({ cameraId: "cam-1", microphoneId: "mic-1", micOn: true, camOn: false, video: true }));
    expect(screen.getByRole("meter", { name: "Microphone level" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Your camera")).toBeNull();
    expect(cameras().map((one) => one.track.readyState)).toEqual(["ended"]);
  });

  it("starts a tutor seen and heard, on the camera the check already opened", async () => {
    render(<Preflight role="tutor" />);

    expect(await screen.findByRole("button", { name: "Microphone on" }, SLOW)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Camera on" })).toBeInTheDocument();
    const self = screen.getByLabelText("Your camera") as HTMLVideoElement;
    // One camera, opened once: the light does not blink between the check and the picture.
    await waitFor(() => expect(self.srcObject).toBe(cameras()[0]?.stream));
    expect(cameras()).toHaveLength(1);
    expect(cameras()[0]!.track.readyState).toBe("live");
  });

  it("offers nothing to switch on to a seat that cannot publish", async () => {
    const onDevices = vi.fn<(devices: PreflightDevices) => void>();
    render(<Preflight canPublish={false} onDevices={onDevices} />);

    expect(await screen.findByRole("button", { name: "Go in" }, SLOW)).toBeEnabled();
    expect(screen.queryByText("How you go in")).toBeNull();
    await waitFor(() => expect(onDevices).toHaveBeenLastCalledWith(expect.objectContaining({ micOn: false, camOn: false })));
  });

  it("starts a parent sitting in neither heard nor seen, until they choose it", async () => {
    const onDevices = vi.fn<(devices: PreflightDevices) => void>();
    render(<Preflight role="parent" onDevices={onDevices} />);

    expect(await screen.findByRole("button", { name: "Microphone off" }, SLOW)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Camera off" })).toBeInTheDocument();
    await waitFor(() => expect(onDevices).toHaveBeenLastCalledWith(expect.objectContaining({ micOn: false, camOn: false })));

    // Chosen once, it is what this browser goes in with next time.
    fireEvent.click(screen.getByRole("button", { name: "Microphone off" }));
    expect(onDevices).toHaveBeenLastCalledWith(expect.objectContaining({ micOn: true }));
    expect(localStorage.getItem("ibgram.studio.micOn")).toBe("on");
  });
});

describe("the camera switch", () => {
  it("puts the picture up and takes it down, and the light goes out with it", async () => {
    render(<Preflight role="tutor" />);
    fireEvent.click(await screen.findByRole("button", { name: "Camera on" }, SLOW));

    expect(screen.getByRole("button", { name: "Camera off" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Your camera")).toBeNull();
    expect(cameras()[0]!.track.readyState).toBe("ended");
    expect(localStorage.getItem("ibgram.studio.cameraOn")).toBe("off");

    // On again: the chosen camera, by name, and it goes back when the screen does.
    fireEvent.click(screen.getByRole("button", { name: "Camera off" }));
    await waitFor(() => expect(cameras()).toHaveLength(2));
    expect(cameras()[1]!.constraints).toEqual({ video: { deviceId: { exact: "cam-1" } } });
    cleanup();
    expect(cameras()[1]!.track.readyState).toBe("ended");
  });

  it("starts off on a weak line, says why, and can still be turned on", async () => {
    // 85 KB in three seconds is ~230 kbps: too little for video, plenty for speech.
    const realNow = performance.now.bind(performance);
    let slow = 0;
    vi.spyOn(performance, "now").mockImplementation(() => realNow() + slow);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        slow = 3_000;
        return new Response(new Uint8Array(PROBE_BYTES));
      }),
    );
    const onDevices = vi.fn<(devices: PreflightDevices) => void>();
    render(<Preflight role="tutor" onDevices={onDevices} />);

    expect(await screen.findByText(/Your connection is weak, so the camera starts off/, undefined, SLOW)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Camera off" })).toBeInTheDocument();
    await waitFor(() => expect(onDevices).toHaveBeenLastCalledWith(expect.objectContaining({ camOn: false, video: false })));
    expect(cameras().every((one) => one.track.readyState === "ended")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Camera off" }));
    expect(screen.queryByText(/Your connection is weak/)).toBeNull();
    expect(screen.getByText(/Video is on because you turned your camera on/)).toBeInTheDocument();
    expect(onDevices).toHaveBeenLastCalledWith(expect.objectContaining({ camOn: true, video: true }));
  });
});

describe("the choice, remembered", () => {
  it("is what this browser chose last time, and a switch changes it for next time", async () => {
    localStorage.setItem("ibgram.studio.micOn", "off");
    localStorage.setItem("ibgram.studio.cameraOn", "on");
    const onDevices = vi.fn<(devices: PreflightDevices) => void>();
    render(<Preflight role="student" onDevices={onDevices} />);

    expect(await screen.findByRole("button", { name: "Microphone off" }, SLOW)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Camera on" })).toBeInTheDocument();
    expect(screen.queryByRole("meter")).toBeNull();
    await waitFor(() => expect(onDevices).toHaveBeenLastCalledWith(expect.objectContaining({ micOn: false, camOn: true })));

    fireEvent.click(screen.getByRole("button", { name: "Microphone off" }));
    expect(localStorage.getItem("ibgram.studio.micOn")).toBe("on");
    expect(onDevices).toHaveBeenLastCalledWith(expect.objectContaining({ micOn: true }));
  });
});

describe("the level meter", () => {
  it("moves from the animation frame, straight onto the bar, and lets go of the microphone after", async () => {
    // A steady 0.25 on every sample: the meter shows its square root, half way.
    class FakeContext {
      state = "running";
      resume = async () => {};
      close = async () => {};
      createAnalyser() {
        return { fftSize: 0, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(0.25) };
      }
      createMediaStreamSource() {
        return { connect: () => {} };
      }
    }
    vi.stubGlobal("AudioContext", FakeContext);
    vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => setTimeout(() => draw(0), 16));
    vi.stubGlobal("cancelAnimationFrame", (frame: number) => clearTimeout(frame));
    render(<Preflight role="student" />);

    const meter = await screen.findByRole("meter", { name: "Microphone level" }, SLOW);
    await waitFor(() => expect(meter).toHaveAttribute("aria-valuenow", "50"));
    expect((meter.firstElementChild as HTMLElement).style.transform).toBe("scaleX(0.5)");

    const listening = opened.filter((one) => typeof one.constraints.audio === "object");
    expect(listening).toHaveLength(1);
    cleanup();
    expect(listening[0]!.track.readyState).toBe("ended");
  });
});
