import { Profiler, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

import type { Peer } from "../Classroom";
import { VideoDock } from "../VideoDock";

/**
 * The faces over the board, in a box that is dragged to a corner.
 *
 * jsdom lays nothing out, so the stage and the box report the rectangles a
 * 1000x600 stage would: the box sits where it was let go until its classes put
 * it in a corner, as the browser would place it.
 */

vi.mock("../VideoTile", () => ({
  VideoTile: ({ peer }: { peer: { identity: string } }) => <span data-tile={peer.identity} />,
}));

const peer = (identity: string) => ({ identity, name: identity, tutor: identity.startsWith("tutor") }) as Peer;
const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;

/** Where the box was let go, before it settles. */
let at = { left: 812, top: 8 };

function mount({ peers = [peer("tutor-1"), peer("student-1")], board = false, controls }: { peers?: Peer[]; board?: boolean; controls?: ReactNode } = {}) {
  const commits = vi.fn();
  const view = render(
    <Profiler id="dock" onRender={commits}>
      <div data-testid="stage">
        <VideoDock peers={peers} board={board} controls={controls} />
      </div>
    </Profiler>,
  );
  const stage = view.getByTestId("stage");
  stage.getBoundingClientRect = () => rect(0, 0, 1000, 600);
  const dock = stage.firstElementChild as HTMLDivElement | null;
  if (dock) {
    dock.setPointerCapture = vi.fn();
    // In the bottom-left corner the browser puts it 12px in and 8px up.
    dock.getBoundingClientRect = () =>
      dock.classList.contains("left-3") && dock.classList.contains("bottom-2") ? rect(12, 472, 180, 120) : rect(at.left, at.top, 180, 120);
  }
  const tiles = () => [...view.container.querySelectorAll("[data-tile]")].map((tile) => tile.getAttribute("data-tile"));
  return { ...view, dock: dock!, commits, tiles };
}

beforeEach(() => {
  // jsdom has none, and testing-library then sends a plain Event with no coordinates.
  vi.stubGlobal("PointerEvent", MouseEvent);
  localStorage.clear();
  at = { left: 812, top: 8 };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the video dock", () => {
  it("follows the pointer without a render, and settles into the nearest corner, which this device keeps", () => {
    const { dock, commits, unmount } = mount();
    dock.animate = vi.fn() as never;
    expect(dock.className).toMatch(/\btop-2\b.*\bright-3\b/);
    const drawn = commits.mock.calls.length;

    fireEvent.pointerDown(dock, { button: 0, clientX: 900, clientY: 60 });
    // A wobble is still a click.
    fireEvent.pointerMove(dock, { buttons: 1, clientX: 904, clientY: 63 });
    expect(dock.style.transform).toBe("");
    expect(dock.setPointerCapture).not.toHaveBeenCalled();

    fireEvent.pointerMove(dock, { buttons: 1, clientX: 400, clientY: 300 });
    expect(dock.style.transform).toBe("translate3d(-500px, 240px, 0)");
    expect(dock.setPointerCapture).toHaveBeenCalledTimes(1);
    fireEvent.pointerMove(dock, { buttons: 1, clientX: 140, clientY: 510 });
    expect(dock.style.transform).toBe("translate3d(-760px, 450px, 0)");
    expect(commits.mock.calls.length).toBe(drawn);

    // Let go low on the left: its middle is below and left of the stage's.
    at = { left: 50, top: 450 };
    fireEvent.pointerUp(dock, { clientX: 140, clientY: 510 });
    expect(dock.style.transform).toBe("");
    expect(dock.className).toMatch(/\bbottom-2\b.*\bflex-col-reverse\b.*\bleft-3\b/);
    expect(localStorage.getItem("ibgram.studio.dock")).toBe("bottom-left");
    // It glides from where it was dropped into the corner rather than jumping.
    expect(dock.animate).toHaveBeenCalledWith(
      [{ transform: "translate3d(38px, -22px, 0)" }, { transform: "translate3d(0, 0, 0)" }],
      expect.objectContaining({ duration: 180 }),
    );
    unmount();

    expect(mount().dock.className).toMatch(/\bbottom-2\b.*\bleft-3\b/);
  });

  it("starts above Help on the board, and ignores a corner it cannot read", () => {
    expect(mount({ board: true }).dock.className).toMatch(/\bbottom-20\b.*\bright-3\b/);
    cleanup();
    localStorage.setItem("ibgram.studio.dock", "middle");
    expect(mount().dock.className).toMatch(/\btop-2\b.*\bright-3\b/);
  });

  it("puts the box back where it was when the browser takes the pointer away", () => {
    const { dock } = mount();
    fireEvent.pointerDown(dock, { button: 0, clientX: 900, clientY: 60 });
    fireEvent.pointerMove(dock, { buttons: 1, clientX: 400, clientY: 300 });
    fireEvent.pointerCancel(dock);
    expect(dock.style.transform).toBe("");
    expect(dock.className).toMatch(/\btop-2\b.*\bright-3\b/);
    expect(localStorage.getItem("ibgram.studio.dock")).toBeNull();
  });

  it("lets go of a press whose release it never heard, so a mouse passing over later does not carry it off", () => {
    const { dock } = mount();
    // A quick flick: the first move and the release both land on the board, so the box hears neither.
    fireEvent.pointerDown(dock, { button: 0, clientX: 900, clientY: 60 });
    // Later the mouse passes over it with no button held.
    fireEvent.pointerMove(dock, { buttons: 0, clientX: 600, clientY: 300 });
    fireEvent.pointerMove(dock, { buttons: 0, clientX: 500, clientY: 350 });
    expect(dock.style.transform).toBe("");
    expect(dock.setPointerCapture).not.toHaveBeenCalled();
    expect(dock.className).toMatch(/\btop-2\b.*\bright-3\b/);

    // A real drag after it still moves the box.
    fireEvent.pointerDown(dock, { button: 0, clientX: 900, clientY: 60 });
    fireEvent.pointerMove(dock, { buttons: 1, clientX: 400, clientY: 300 });
    expect(dock.style.transform).toBe("translate3d(-500px, 240px, 0)");
  });

  it("folds into a Video pill and back, the faces in the order given, and a drag is never taken for a press", () => {
    const view = mount();
    expect(view.tiles()).toEqual(["tutor-1", "student-1"]);
    const pill = () => view.getByRole("button", { name: /video/i });

    // Dragged by the button: the box moves, the faces stay.
    fireEvent.pointerDown(pill(), { button: 0, clientX: 900, clientY: 60 });
    fireEvent.pointerMove(pill(), { buttons: 1, clientX: 500, clientY: 60 });
    fireEvent.pointerUp(pill(), { clientX: 500, clientY: 60 });
    fireEvent.click(pill());
    expect(pill()).toHaveTextContent("Hide video");
    expect(view.tiles()).toHaveLength(2);

    // Pressed where it is: put away, and counted on the pill.
    fireEvent.pointerDown(pill(), { button: 0, clientX: 900, clientY: 60 });
    fireEvent.pointerUp(pill(), { clientX: 900, clientY: 60 });
    fireEvent.click(pill());
    expect(pill()).toHaveTextContent("Video (2)");
    expect(pill()).toHaveAttribute("title", "Show the video");
    expect(view.tiles()).toEqual([]);

    fireEvent.click(pill());
    expect(view.tiles()).toEqual(["tutor-1", "student-1"]);
  });

  it("is not there with nobody to show, and carries the full-screen controls on their own", () => {
    expect(mount({ peers: [] }).dock).toBeNull();
    cleanup();

    const view = mount({ peers: [], controls: <button type="button">Leave</button> });
    expect(view.getByRole("button", { name: "Leave" })).toBeInTheDocument();
    expect(view.queryByRole("button", { name: /video/i })).toBeNull();
  });
});
