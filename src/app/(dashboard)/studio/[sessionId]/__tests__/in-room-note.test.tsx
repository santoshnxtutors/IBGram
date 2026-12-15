import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

/**
 * What the in-room note says about itself, and what becomes of the typing. A
 * tutor on a dropped line must not be told their write-up is safe while none of
 * it has left the browser, and must not lose it when the page reloads.
 */

const actions = vi.hoisted(() => ({ load: vi.fn(), draft: vi.fn(), save: vi.fn() }));

vi.mock("../note-actions", () => ({
  loadRoomNoteAction: actions.load,
  saveNoteDraftAction: actions.draft,
  saveRoomNoteAction: actions.save,
}));

const { InRoomNote } = await import("../InRoomNote");

const EMPTY = {
  ok: true,
  topicsCovered: "",
  homework: "",
  homeworkDue: "",
  studentRating: "",
  privateNote: "",
  sharedWithParent: false,
  fromDraft: false,
};

async function open(saved: Partial<typeof EMPTY> = {}) {
  actions.load.mockResolvedValue({ ...EMPTY, ...saved });
  render(<InRoomNote roomId="room-1" sessionId="sess-1" role="tutor" />);
  // The stored note arrives.
  await act(async () => {});
}

const WHOLE = "Vectors. Dot product. The whole proof we did today.";

const box = (label: string) => screen.getByLabelText<HTMLInputElement | HTMLTextAreaElement>(label);
const fill = (label: string, text: string) => fireEvent.change(box(label), { target: { value: text } });
const type = (text: string) => fill("What the lesson covered", text);
const seconds = (count: number) => act(() => vi.advanceTimersByTimeAsync(count * 1000));
const status = () => screen.queryByRole("status")?.textContent ?? "";
const saveButton = () => screen.getByRole<HTMLButtonElement>("button", { name: /^(Save the note|Saving…)$/ });
const pressSave = () => act(async () => void fireEvent.click(saveButton()));

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  actions.draft.mockResolvedValue({ ok: true });
  actions.save.mockResolvedValue({ ok: true, message: "Note saved." });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("what the note says about its draft", () => {
  it("says it is kept only once the server has answered", async () => {
    let answer = (_: { ok: boolean }) => {};
    actions.draft.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await open();

    type("Vectors");
    await seconds(3);
    expect(actions.draft).toHaveBeenCalledWith({ roomId: "room-1", topicsCovered: "Vectors", homework: "", homeworkDue: "" });
    expect(status()).toBe("");

    await act(async () => answer({ ok: true }));
    expect(status()).toBe("Draft kept.");
  });

  it.each([
    ["refuses it", () => Promise.resolve({ ok: false })],
    ["cannot be reached", () => Promise.reject(new Error("offline"))],
  ])("says it is not saved yet when the server %s, and goes on trying", async (_, fail) => {
    actions.draft.mockImplementationOnce(fail).mockImplementationOnce(fail);
    await open();
    expect(screen.getByText("Draft kept as you type")).toBeTruthy();

    type("Vectors");
    await seconds(3);
    expect(status()).toMatch(/^Not saved yet\./);
    expect(screen.queryByText("Draft kept as you type")).toBeNull();

    // Nothing more is typed, and it still tries again.
    await seconds(3);
    expect(actions.draft).toHaveBeenCalledTimes(2);
    expect(status()).toMatch(/^Not saved yet\./);

    // Typing on does not hide that the text is at risk.
    type("Vectors and planes");
    expect(status()).toMatch(/^Not saved yet\./);

    await seconds(3);
    expect(actions.draft).toHaveBeenLastCalledWith(expect.objectContaining({ topicsCovered: "Vectors and planes" }));
    expect(status()).toBe("Draft kept.");
    expect(screen.getByText("Draft kept as you type")).toBeTruthy();

    // And it stops once the text is safe.
    await seconds(30);
    expect(actions.draft).toHaveBeenCalledTimes(3);
  });

  it("does not let an answer about older text speak for what was typed since", async () => {
    let answer = (_: { ok: boolean }) => {};
    actions.draft.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await open();

    type("Vec");
    await seconds(3);
    type("Vectors");
    await act(async () => answer({ ok: true }));
    expect(status()).toBe("");

    await seconds(3);
    expect(actions.draft).toHaveBeenLastCalledWith(expect.objectContaining({ topicsCovered: "Vectors" }));
    expect(status()).toBe("Draft kept.");

    type("Vectors, lines");
    expect(status()).toBe("");
  });

  it.each([
    ["its draft was kept", () => seconds(3), "Draft kept."],
    ["the note was saved", pressSave, "Note saved."],
  ])("sends the text again when it goes back to what it was once %s, with another on its way", async (_, keep, said) => {
    await open();
    type(WHOLE);
    await keep();
    expect(status()).toBe(said);

    let answer = (_: { ok: boolean }) => {};
    actions.draft.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    type("Vectors.");
    await seconds(3);
    type(WHOLE);
    const meanwhile = status();
    await act(async () => answer({ ok: true }));
    await seconds(3);
    expect(actions.draft).toHaveBeenLastCalledWith(expect.objectContaining({ topicsCovered: WHOLE }));
    expect(status()).toBe("Draft kept.");
    // The server was about to hold the other text, so nothing was claimed about this one.
    expect(meanwhile).toBe("");
  });

  it("does not queue another behind one the server has not answered", async () => {
    actions.draft.mockReturnValue(new Promise(() => {}));
    await open();
    type("Vectors");
    await seconds(3);
    type(WHOLE);
    await seconds(30);
    expect(actions.draft).toHaveBeenCalledTimes(1);
  });

  it("does not queue a third behind one sent on the way out of the form, once the first is answered", async () => {
    let first: (answer: { ok: boolean }) => void = () => {};
    actions.draft.mockReturnValueOnce(new Promise((resolve) => (first = resolve))).mockReturnValue(new Promise(() => {}));
    await open();
    type("Vectors");
    await seconds(3);
    type(WHOLE);
    fireEvent.blur(box("What the lesson covered"));
    expect(actions.draft).toHaveBeenCalledTimes(2);

    await act(async () => first({ ok: true }));
    await seconds(30);
    expect(actions.draft).toHaveBeenCalledTimes(2);
    // Nor is the newer text called kept on the strength of the older answer.
    expect(status()).toBe("");
  });

  it("calls it a draft, and says what finishes it", async () => {
    await open();
    expect(screen.getByText("Draft kept as you type")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save the note", description: /a draft until you save the note/ })).toBeTruthy();
  });

  it("says where the draft waits if the class ends first, and that the private note is not in it", async () => {
    await open();
    const told = (words: RegExp) => screen.getByRole("button", { name: "Save the note", description: words });
    expect(told(/waits for you under Lesson notes, not yet sent/)).toBeTruthy();
    expect(told(/private note is only kept by saving here/)).toBeTruthy();
  });

  it("does not say typing is being saved while the note has not opened", async () => {
    actions.load.mockReturnValue(new Promise(() => {}));
    render(<InRoomNote roomId="room-1" sessionId="sess-1" role="tutor" />);
    type("Vectors");
    await seconds(30);
    expect(actions.draft).not.toHaveBeenCalled();
    expect(screen.queryByText("Draft kept as you type")).toBeNull();
  });

  it("writes nothing when a note is only opened and read", async () => {
    await open({ topicsCovered: "Vectors", homework: "Ex 4B", fromDraft: true });
    await seconds(30);
    expect(actions.draft).not.toHaveBeenCalled();
    expect(status()).toBe("Picked up where you left off.");
  });

  it("leaves the last word to the note's own save", async () => {
    await open();
    type("Vectors");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save the note" })));
    expect(status()).toBe("Note saved.");

    await seconds(30);
    expect(actions.draft).not.toHaveBeenCalled();
    expect(status()).toBe("Note saved.");
  });

  it("still does when a draft sent meanwhile is answered after it", async () => {
    let saved = (_: { ok: boolean; message: string }) => {};
    let kept = (_: { ok: boolean }) => {};
    actions.save.mockReturnValue(new Promise((resolve) => (saved = resolve)));
    actions.draft.mockReturnValue(new Promise((resolve) => (kept = resolve)));
    await open();
    type("Vectors");
    fireEvent.click(screen.getByRole("button", { name: "Save the note" }));
    await seconds(3);
    expect(actions.draft).toHaveBeenCalledTimes(1);

    await act(async () => saved({ ok: true, message: "Note saved." }));
    await act(async () => kept({ ok: false }));
    await seconds(30);
    expect(status()).toBe("Note saved.");
    expect(actions.draft).toHaveBeenCalledTimes(1);
  });

  it("does not keep trying to save a note of nothing but spaces", async () => {
    await open();
    type("   ");
    await seconds(30);
    expect(actions.draft).not.toHaveBeenCalled();
    expect(status()).toBe("");
  });
});

describe("typing the server has not had", () => {
  /** What Next throws for an action the server no longer knows, after a deploy. */
  const retired = () =>
    Promise.reject(
      Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" }),
    );

  it.each([
    ["an autosave", actions.draft, () => seconds(3)],
    ["Save the note", actions.save, pressSave],
  ])("is back after the reload when %s finds the page older than the server", async (_, action, send) => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    action.mockImplementationOnce(retired);
    await open({ topicsCovered: "Vectors" });
    type(WHOLE);
    await send();
    expect(reload).toHaveBeenCalledTimes(1);

    cleanup();
    await open({ topicsCovered: "Vectors" });
    expect(box("What the lesson covered").value).toBe(WHOLE);
    await seconds(3);
    expect(actions.draft).toHaveBeenLastCalledWith(expect.objectContaining({ topicsCovered: WHOLE }));
    expect(status()).toBe("Draft kept.");
  });

  it("is still there when the form is closed and opened again", async () => {
    await open();
    type(WHOLE);
    fill("Homework", "Ex 4B");
    fill("Due by", "2026-12-22");
    cleanup();

    await open();
    expect(["What the lesson covered", "Homework", "Due by"].map((label) => box(label).value)).toEqual([
      WHOLE,
      "Ex 4B",
      "2026-12-22",
    ]);
  });

  it("is the text that was put back, when the form closes with another on its way", async () => {
    await open({ topicsCovered: WHOLE });
    actions.draft.mockReturnValueOnce(new Promise(() => {}));
    type("Vectors.");
    await seconds(3);
    type(WHOLE);
    cleanup();

    // The one on its way has landed by now.
    await open({ topicsCovered: "Vectors.", fromDraft: true });
    expect(box("What the lesson covered").value).toBe(WHOLE);
  });

  it("is let go once the server has it, so it never covers a newer copy", async () => {
    await open();
    type("Vectors");
    await seconds(3);
    cleanup();
    await open({ topicsCovered: WHOLE, fromDraft: true });
    expect(box("What the lesson covered").value).toBe(WHOLE);
  });
});

/**
 * The note desk opens a class ended without Save the note from the server's
 * draft. The autosave waited for a three-second pause that steady typing never
 * gave it, and nothing was sent when the form went away, so that draft could be
 * minutes old, or not there at all.
 */
describe("typing on its way to the server", () => {
  it("is sent while the tutor types on, not only once they stop", async () => {
    await open();
    let typed = "";
    for (const word of "Vectors and the dot product then the whole proof".split(" ")) {
      typed += `${word} `;
      type(typed);
      await seconds(2);
    }
    // Eighteen seconds without a pause: the server is three behind at most.
    expect(actions.draft).toHaveBeenLastCalledWith(
      expect.objectContaining({ topicsCovered: expect.stringContaining("then the whole") }),
    );
    expect(screen.getByText("Draft kept as you type")).toBeTruthy();
  });

  it("is sent at once when the form closes, as it does for another panel or the end of the class", async () => {
    await open();
    type(WHOLE);
    fill("Homework", "Ex 4B");
    await seconds(1);
    cleanup();
    expect(actions.draft).toHaveBeenCalledTimes(1);
    expect(actions.draft).toHaveBeenCalledWith({ roomId: "room-1", topicsCovered: WHOLE, homework: "Ex 4B", homeworkDue: "" });
  });

  it("is sent at once when the tutor moves on from the form, but not for moving about inside it", async () => {
    await open();
    type(WHOLE);
    // On to the next box: still writing the note.
    fireEvent.blur(box("What the lesson covered"), { relatedTarget: box("Homework") });
    expect(actions.draft).not.toHaveBeenCalled();

    // Out of the form: the End class button, another panel, another window.
    await act(async () => void fireEvent.blur(box("Homework")));
    expect(actions.draft).toHaveBeenCalledTimes(1);
    expect(actions.draft).toHaveBeenCalledWith(expect.objectContaining({ topicsCovered: WHOLE }));
    expect(status()).toBe("Draft kept.");

    // And once is enough: the form closing straight after sends nothing more.
    cleanup();
    expect(actions.draft).toHaveBeenCalledTimes(1);
  });

  it("is sent when the classroom asks for it, which is what ending the class can wait for", async () => {
    const flushRef: { current: (() => Promise<void>) | null } = { current: null };
    let answer: (kept: { ok: boolean }) => void = () => {};
    actions.draft.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    actions.load.mockResolvedValue(EMPTY);
    render(<InRoomNote roomId="room-1" sessionId="sess-1" role="tutor" flushRef={flushRef} />);
    await act(async () => {});
    type(WHOLE);

    let sent = false;
    await act(async () => {
      void flushRef.current!().then(() => (sent = true));
      // Asked again in the same breath, as a blur and End class can: once is enough.
      void flushRef.current!();
    });
    expect(actions.draft).toHaveBeenCalledTimes(1);
    expect(actions.draft).toHaveBeenCalledWith(expect.objectContaining({ topicsCovered: WHOLE }));
    // Not before the server has it.
    expect(sent).toBe(false);
    await act(async () => answer({ ok: true }));
    expect(sent).toBe(true);

    // Nothing is left to ask for once the form has gone.
    cleanup();
    expect(flushRef.current).toBeNull();
  });

  it("has nothing to send for a note that was only read, or one that did not open", async () => {
    await open({ topicsCovered: "Vectors", homework: "Ex 4B" });
    fireEvent.blur(box("Homework"));
    cleanup();

    actions.load.mockRejectedValueOnce(new Error("offline"));
    render(<InRoomNote roomId="room-1" sessionId="sess-1" role="tutor" />);
    await act(async () => {});
    type("Vectors");
    fireEvent.blur(box("What the lesson covered"));
    cleanup();
    expect(actions.draft).not.toHaveBeenCalled();
  });

  it("lets this tab's copy go once a send made on the way out is answered, so it never covers a newer one", async () => {
    await open();
    type("Vectors");
    cleanup();
    // The answer arrives with the form already gone.
    await act(async () => {});
    await open({ topicsCovered: WHOLE, fromDraft: true });
    expect(box("What the lesson covered").value).toBe(WHOLE);
  });

  it("keeps this tab's copy when a later text went after the one just answered", async () => {
    let first: (answer: { ok: boolean }) => void = () => {};
    actions.draft.mockReturnValueOnce(new Promise((resolve) => (first = resolve))).mockReturnValue(new Promise(() => {}));
    await open();
    type(WHOLE);
    await seconds(3);
    type("Vectors.");
    fireEvent.blur(box("What the lesson covered"));
    type(WHOLE);
    await act(async () => first({ ok: true }));
    cleanup();

    // The later one has landed by now, and the form's last send never did.
    actions.draft.mockResolvedValue({ ok: true });
    await open({ topicsCovered: "Vectors.", fromDraft: true });
    expect(box("What the lesson covered").value).toBe(WHOLE);
  });
});

/**
 * The private note is in no draft, so this tab's copy is the only one until the
 * note is saved. The saved one used to win over it whenever the form opened, and
 * the form opens again on every change of panel.
 */
describe("the private note in this tab", () => {
  it.each([
    ["added to", "Saved private. New worry about her algebra."],
    ["cleared from", ""],
  ])("keeps what was %s a saved private note when the form is closed and opened again", async (_, typed) => {
    await open({ topicsCovered: "Vectors.", privateNote: "Saved private." });
    fill("Private note", typed);
    cleanup();

    await open({ topicsCovered: "Vectors.", privateNote: "Saved private." });
    expect(box("Private note").value).toBe(typed);
  });

  it("keeps no copy of a private note that was only read, so it never covers one changed since", async () => {
    await open({ topicsCovered: "Vectors.", privateNote: "Saved private." });
    cleanup();

    await open({ topicsCovered: "Vectors.", privateNote: "Rewritten at the note desk." });
    expect(box("Private note").value).toBe("Rewritten at the note desk.");
  });

  it("lets its copy go once the note is saved, so it never covers one changed since", async () => {
    await open({ topicsCovered: "Vectors." });
    fill("Private note", "Worry about her algebra.");
    await pressSave();
    expect(status()).toBe("Note saved.");
    cleanup();

    await open({ topicsCovered: "Vectors.", privateNote: "Rewritten at the note desk." });
    expect(box("Private note").value).toBe("Rewritten at the note desk.");
  });
});

describe("a note that did not load", () => {
  const FAILURES = [
    ["refuses it", () => Promise.resolve({ ok: false })],
    ["cannot be reached", () => Promise.reject(new Error("offline"))],
  ] as const;

  async function openFailing(fail: () => Promise<unknown>) {
    actions.load.mockImplementationOnce(fail);
    render(<InRoomNote roomId="room-1" sessionId="sess-1" role="tutor" />);
    await act(async () => {});
  }

  it.each(FAILURES)("says so when the server %s, and opens on a second try", async (_, fail) => {
    await openFailing(fail);
    expect(screen.getByRole("alert").textContent).toMatch(/did not load/);
    expect(screen.queryByText("Draft kept as you type")).toBeNull();

    actions.load.mockResolvedValue({ ...EMPTY, topicsCovered: "Saved last week", homeworkDue: "2026-12-22" });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(box("What the lesson covered").value).toBe("Saved last week");
    expect(box("Due by").value).toBe("2026-12-22");
    expect(screen.getByText("Draft kept as you type")).toBeTruthy();
  });

  // The form is blank because nothing arrived, not because nothing was written:
  // saving it, or autosaving it, would replace the note already kept.
  it.each(FAILURES)("is not autosaved or saved when the server %s, whatever is in the boxes", async (_, fail) => {
    await openFailing(fail);
    type("Vectors");
    await seconds(30);
    fireEvent.click(saveButton());
    expect(actions.draft).not.toHaveBeenCalled();
    expect(actions.save).not.toHaveBeenCalled();
  });

  it.each(FAILURES)("cannot be typed into when the server %s", async (_, fail) => {
    await openFailing(fail);
    for (const label of [
      "What the lesson covered",
      "Homework",
      "Due by",
      "How the class went, out of 5",
      "Private note",
      "Share the topics and homework with the family",
    ]) {
      expect(box(label).disabled, label).toBe(true);
    }
    expect(saveButton().disabled).toBe(true);
  });

  it("reloads the page when it is older than the server, instead of sitting unopened", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    await openFailing(() =>
      Promise.reject(Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" })),
    );
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("can be typed into as soon as it has opened", async () => {
    await open();
    expect(box("What the lesson covered").disabled).toBe(false);
    expect(box("Private note").disabled).toBe(false);
  });
});

describe("the note's own save", () => {
  // The note is written, and the family told, before the answer is sent: a call
  // that fails may have done both, so the form cannot say that it did neither.
  it("says it may not have been saved when no answer comes, and can be pressed again", async () => {
    actions.save.mockRejectedValueOnce(new Error("offline"));
    await open();
    type("Vectors");
    await pressSave();
    expect(screen.getByRole("alert").textContent).toBe(
      "The note may not have been saved. Check your connection and press Save the note again.",
    );
    expect(saveButton().disabled).toBe(false);

    await pressSave();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(status()).toBe("Note saved.");
  });
});
