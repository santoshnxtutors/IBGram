import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { Markscheme, PaperQuestion } from "@/lib/studio/pastpaper";

import { Wire, person } from "./fake-class";

/**
 * Past-paper mode when a server call fails.
 *
 * Every press disabled the buttons until its answer came back, and a call
 * that threw never came back: the tutor was left looking at a list they could
 * not press until they reloaded the room.
 */

const server = vi.hoisted(() => ({
  list: vi.fn(),
  open: vi.fn(),
  scheme: vi.fn(),
  release: vi.fn(),
}));
vi.mock("../paper-actions", () => ({
  listPaperQuestionsAction: server.list,
  openPaperAction: server.open,
  loadMarkschemeAction: server.scheme,
  releaseMarkschemeAction: server.release,
}));

const { PastPaper } = await import("../PastPaper");

const momentum: PaperQuestion = {
  id: "phy-hl-01",
  subject: "physics",
  level: "HL",
  session: "IBGram Practice Set 1",
  paper: "Paper 2",
  questionNumber: "1",
  marks: 4,
  topic: "momentum",
  text: "Show that momentum is conserved.",
  tutorHint: "They forget the recoil.",
};
const scheme: Markscheme = { questionId: "phy-hl-01", totalMarks: 4, points: [{ marks: 4, text: "before = after" }] };

const offline = () => Promise.reject(new TypeError("Failed to fetch"));

let wire: Wire;

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve));
  });

const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};

/** The tutor, in past-paper mode with the practice sets listed. */
async function tutor() {
  const room = wire.join(person("tutor"));
  render(<PastPaper room={room as never} roomId="room-1" role="tutor" canModerate />);
  await settle();
}

beforeEach(() => {
  wire = new Wire();
  sessionStorage.clear();
  server.list.mockResolvedValue([momentum]);
  server.open.mockResolvedValue(momentum);
  server.scheme.mockResolvedValue(scheme);
  server.release.mockResolvedValue(scheme);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("a call that fails", () => {
  it("leaves the list to press again when a question does not open, and says why", async () => {
    await tutor();
    server.open.mockImplementationOnce(offline);
    await press(/^momentum/);

    expect(screen.getByRole("alert")).toHaveTextContent("Check your connection");
    expect(screen.getByRole("button", { name: /^momentum/ })).toBeEnabled();

    await press(/^momentum/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(momentum.text)).toBeInTheDocument();
  });

  it("leaves Show markscheme to me to press again when the markscheme does not load", async () => {
    await tutor();
    await press(/^momentum/);
    server.scheme.mockImplementationOnce(offline);
    await press("Show markscheme to me");

    expect(screen.getByRole("alert")).toHaveTextContent("The markscheme could not be loaded");
    expect(screen.getByRole("button", { name: "Show markscheme to me" })).toBeEnabled();
  });

  it("can release again after a release that did not go through, and sent the student nothing", async () => {
    await tutor();
    await press(/^momentum/);
    server.release.mockImplementationOnce(offline);
    await press("Release to student");
    await press("Yes, release it");

    expect(screen.getByRole("alert")).toHaveTextContent("The markscheme could not be released");
    expect(wire.from("tutor-1", "paper").map((frame) => frame.body.t)).toEqual(["open"]);
    expect(screen.getByRole("button", { name: /^momentum/ })).toBeEnabled();

    await press("Release to student");
    await press("Yes, release it");
    expect(wire.from("tutor-1", "paper").map((frame) => frame.body.t)).toEqual(["open", "release"]);
  });

  it("says the practice sets could not be loaded, never Loading for good, and lists them on Try again", async () => {
    server.list.mockImplementationOnce(offline);
    await tutor();

    expect(screen.queryByText("Loading the practice sets…")).toBeNull();
    expect(screen.getByText(/The practice sets could not be loaded/)).toBeInTheDocument();

    await press("Try again");
    expect(server.list).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: /^momentum/ })).toBeEnabled();
  });

  it("reloads the page when it is older than the server", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    await tutor();
    server.open.mockRejectedValueOnce(
      Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" }),
    );
    await press(/^momentum/);

    expect(reload).toHaveBeenCalledTimes(1);
  });
});
