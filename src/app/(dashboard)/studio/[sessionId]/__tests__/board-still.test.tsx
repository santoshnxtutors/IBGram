import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

import { FakeRecord, advance, canvases, picture, stroke } from "./fake-class";

/**
 * A saved page, opened from the class record: it holds only its pictures'
 * addresses, so the canvas fetches each picture from the class's own store,
 * once, and an imported PDF page shows as the page it was.
 */

vi.mock("@excalidraw/excalidraw", async () => (await import("./fake-class")).excalidraw);

const { default: BoardCanvas } = await import("../BoardCanvas");

let record: FakeRecord;

beforeEach(() => {
  vi.useFakeTimers();
  record = new FakeRecord();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  canvases.length = 0;
});

describe("a saved page with pictures on it", () => {
  it("fetches each picture once, from the class's own store and nowhere else", async () => {
    const SRC = "/api/media/studio-board/class-1/file-one-1234.jpeg";
    render(
      <BoardCanvas
        sessionId="class-1"
        elements={[
          picture("page", "file-one-1234", { status: "saved", locked: true, width: 1000, height: 1414, customData: { src: SRC } }),
          picture("again", "file-one-1234", { status: "saved", customData: { src: SRC } }),
          picture("elsewhere", "file-two-1234", { status: "saved", customData: { src: "https://evil.example/x.png" } }),
          stroke("working"),
        ]}
      />,
    );
    await advance(1_000);
    expect(record.media).toEqual([SRC]);
    expect(Object.keys(canvases[0]!.files)).toEqual(["file-one-1234"]);
    expect(canvases[0]!.props.viewModeEnabled).toBe(true);
  });

  it("fetches nothing for a page of handwriting", async () => {
    render(<BoardCanvas sessionId="class-1" elements={[stroke("working")]} />);
    await advance(1_000);
    expect(record.media).toEqual([]);
  });
});
