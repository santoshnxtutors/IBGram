import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * The recap panel when the server does not answer.
 *
 * A call that failed left it as it was the moment before: "Putting the recap
 * together…" for ever, or "Keeping…" on a button that could not be pressed
 * again, with nothing said. On a classroom line that drops, that is the usual
 * case and not the odd one.
 */

const actions = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }));

vi.mock("../note-actions", () => ({ loadRecapAction: actions.load, saveRecapAction: actions.save }));

const { Recap } = await import("../Recap");

const BODY = "Asha Rao — Maths AA HL, 2026-12-15\n\nWhat we covered\n- Integration by parts.";

const box = () => screen.getByLabelText<HTMLTextAreaElement>("Recap for the family");
const keep = () => screen.getByRole<HTMLButtonElement>("button", { name: /^(Keep this recap|Keeping…)$/ });
const rebuild = () => screen.getByRole("button", { name: "Rebuild from the lesson" });
const open = () => render(<Recap roomId="room-1" sessionId="sess-000001" role="tutor" />);

/** What Next throws for an action the server no longer knows, after a deploy. */
const retired = () =>
  Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" });

beforeEach(() => {
  sessionStorage.clear();
  actions.load.mockResolvedValue({ ok: true, body: BODY });
  actions.save.mockResolvedValue({ ok: true, message: "Recap kept with the lesson record." });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("the recap when a call fails", () => {
  it("says it could not be put together, and builds it when asked again", async () => {
    actions.load.mockRejectedValueOnce(new Error("offline"));
    open();

    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be put together/);
    // Not still waiting: there is nothing on its way.
    expect(box().placeholder).toBe("");

    fireEvent.click(rebuild());
    await waitFor(() => expect(box().value).toBe(BODY));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says so when a rebuild fails, and leaves what is in the box alone", async () => {
    open();
    await waitFor(() => expect(box().value).toBe(BODY));

    actions.load.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(rebuild());

    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be put together/);
    expect(box().value).toBe(BODY);
  });

  it("says it was not kept, and can be pressed again", async () => {
    actions.save.mockRejectedValueOnce(new Error("offline"));
    open();
    await waitFor(() => expect(box().value).toBe(BODY));

    fireEvent.click(keep());
    expect((await screen.findByRole("alert")).textContent).toMatch(/was not kept/);
    expect(keep().disabled).toBe(false);

    fireEvent.click(keep());
    expect((await screen.findByRole("status")).textContent).toBe("Recap kept with the lesson record.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reloads the page when keeping the recap finds it older than the server", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    actions.save.mockRejectedValueOnce(retired());
    open();
    await waitFor(() => expect(box().value).toBe(BODY));

    fireEvent.click(keep());
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it("reloads the page when building the recap finds it older than the server", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    actions.load.mockRejectedValueOnce(retired());
    open();

    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });
});
