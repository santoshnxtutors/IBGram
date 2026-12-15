import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * The attendance panel when the server does not answer.
 *
 * A read that failed left "Reading what the room saw…" up for ever, and one the
 * server refused was shown as "Nobody to mark for this class yet", which is a
 * different fact. A mark that failed left that student's four buttons disabled
 * with nothing said, so the tutor could neither see that it had not been
 * recorded nor press it again.
 */

const actions = vi.hoisted(() => ({ load: vi.fn(), confirm: vi.fn() }));

vi.mock("../note-actions", () => ({
  loadAttendanceProposalAction: actions.load,
  confirmAttendanceAction: actions.confirm,
}));

const { AttendanceConfirm } = await import("../AttendanceConfirm");

const seen = (over: Record<string, unknown>) => ({
  proposed: "present",
  prefill: "present",
  joinedAt: "2026-12-15T10:00:00.000Z",
  leftAt: null,
  presentMinutes: 55,
  coveragePercent: 92,
  rejoins: 0,
  reasons: [],
  marked: null,
  ...over,
});
const ROWS = [
  seen({ userId: "tutor-1", name: "You", role: "tutor" }),
  seen({ userId: "stu-1", name: "Asha Rao", role: "student" }),
];

const open = () => render(<AttendanceConfirm roomId="room-1" sessionId="sess-000001" role="tutor" />);
const present = () => screen.getByRole<HTMLButtonElement>("button", { name: /^Present/ });

beforeEach(() => {
  sessionStorage.clear();
  actions.load.mockResolvedValue({ ok: true, rows: ROWS });
  actions.confirm.mockResolvedValue({ ok: true, message: "Marked present." });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("attendance when a call fails", () => {
  it.each([
    ["refuses it", () => Promise.resolve({ ok: false })],
    ["cannot be reached", () => Promise.reject(new Error("offline"))],
  ])("says the room's record could not be read when the server %s, and reads it when asked again", async (_, fail) => {
    actions.load.mockImplementationOnce(fail);
    open();

    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be loaded/);
    // Neither still waiting, nor claiming there is nobody in the class.
    expect(screen.queryByText(/Reading what the room saw/)).toBeNull();
    expect(screen.queryByText(/Nobody to mark/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Asha Rao")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not call a read the server refused an empty class", async () => {
    actions.load.mockResolvedValueOnce({ ok: false });
    open();

    await waitFor(() => expect(screen.queryByText(/Reading what the room saw/)).toBeNull());
    expect(screen.queryByText(/Nobody to mark/)).toBeNull();
  });

  it("still says so when the class really has nobody to mark", async () => {
    actions.load.mockResolvedValueOnce({ ok: true, rows: [ROWS[0]] });
    open();

    expect(await screen.findByText(/Nobody to mark/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // The mark is written before the answer is sent, so a call that fails may
  // have recorded it all the same: the panel cannot say that it did not.
  it("says a mark may not have been recorded, never that it was not, and lets it be pressed again", async () => {
    actions.confirm.mockRejectedValueOnce(new Error("offline"));
    open();
    await screen.findByText("Asha Rao");

    fireEvent.click(present());
    const said = (await screen.findByRole("alert")).textContent;
    expect(said).toMatch(/may not have been recorded/);
    expect(said).toMatch(/never counts twice/);
    expect(said).not.toMatch(/was not recorded/);
    expect(present().disabled).toBe(false);

    fireEvent.click(present());
    expect((await screen.findByRole("status")).textContent).toBe("Marked present.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(actions.confirm).toHaveBeenCalledTimes(2);
  });

  it("keeps the mark's own answer when only the read after it fails", async () => {
    open();
    await screen.findByText("Asha Rao");

    actions.load.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(present());

    expect((await screen.findByRole("status")).textContent).toBe("Marked present.");
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be loaded/);
    // The people are still listed, to be read again or marked again.
    expect(screen.getByText("Asha Rao")).toBeTruthy();
  });

  /** What Next throws for an action the server no longer knows, after a deploy. */
  const retired = () =>
    Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" });

  it("reloads the page when a mark finds it older than the server", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    actions.confirm.mockRejectedValueOnce(retired());
    open();
    await screen.findByText("Asha Rao");

    fireEvent.click(present());
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it("reloads the page when the read finds it older than the server", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    actions.load.mockRejectedValueOnce(retired());
    open();

    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });
});
