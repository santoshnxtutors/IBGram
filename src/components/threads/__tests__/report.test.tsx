import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Viewer } from "@/lib/threads/types";

import type { ThreadDetail, ThreadMessage, ThreadParticipantView } from "../types";

/**
 * Where "Report this message" is offered, and what pressing it sends.
 *
 * The server re-checks everything (`fileReport`), so these are not the
 * security boundary. They are the parts a person sees, and each one has a way
 * to be wrong that a screenshot would not show:
 *
 *   - Report on a reply from operations, inside the conversation WITH
 *     operations, files a complaint about the team into the queue that team
 *     works. It must not be offered in a support thread.
 *   - An observer has no business reporting into a conversation they are
 *     silently watching.
 *   - The block box must name the other person, and only the other person —
 *     an operations line in a tutoring thread is reported, never blocked.
 *   - The answer on screen must be the server's sentence, not a guess.
 */

/**
 * Deliberately never cleared in a `beforeEach`. Under vitest 2.1, clearing a
 * mock and then letting it reject fails the test with that rejection even
 * though the dialog catches it — the alert renders and the test still goes
 * red. Each test that presses Send sets its own answer instead.
 */
const reportMessageAction = vi.hoisted(() => vi.fn());
vi.mock("../report-action", () => ({ reportMessageAction }));

const { ThreadView } = await import("../ThreadView");

const student: ThreadParticipantView = {
  userId: "u-student", role: "student", invisible: false, leftAt: null, name: "Asha Rao", avatarUrl: null, isSelf: true,
};
const tutor: ThreadParticipantView = {
  userId: "u-tutor", role: "tutor", invisible: false, leftAt: null, name: "Vikram Mehta", avatarUrl: null,
};

function msg(over: Partial<ThreadMessage>): ThreadMessage {
  return {
    id: "m1", senderId: "u-tutor", body: "Send me your number", kind: "text",
    attachmentUrl: null, attachmentName: null, attachmentMime: null, attachmentSize: null,
    meta: null, createdAt: new Date("2026-11-12T10:00:00Z").toISOString(),
    readAt: null, deletedAt: null, replyTo: null, mine: false,
    ...over,
  };
}

const incoming = msg({});
const mine = msg({ id: "m2", senderId: "u-student", body: "Why?", mine: true });
const fromOps = msg({ id: "m3", senderId: "u-ops", body: "Operations here." });

function thread(kind: string, messages: ThreadMessage[]): ThreadDetail {
  return { id: "t1", kind, subject: null, status: "active", permanent: true, participants: [tutor, student], messages };
}

const asStudent: Viewer = { kind: "user", userId: "u-student" };
const actions = {
  sendText: async () => {},
  sendFile: async () => {},
  deleteMessage: () => {},
  retryMessage: () => {},
  notifyTyping: () => {},
};

function view(t: ThreadDetail, withActions = true) {
  return render(
    <ThreadView
      thread={t}
      messages={t.messages}
      viewer={asStudent}
      canSend={withActions}
      sendRefusal={withActions ? null : "observer-cannot-send"}
      actions={withActions ? actions : undefined}
    />,
  );
}


describe("Report this message", () => {
  it("is offered on the other person's message in a tutoring thread, and not on your own", () => {
    view(thread("tutoring", [incoming, mine]));
    expect(screen.getAllByRole("button", { name: "Report this message" })).toHaveLength(1);
  });

  it("is not offered in a support thread, which is already the conversation with operations", () => {
    view(thread("support", [incoming]));
    expect(screen.queryByRole("button", { name: "Report this message" })).toBeNull();
  });

  it("is not offered to a read-only observer", () => {
    view(thread("tutoring", [incoming]), false);
    expect(screen.queryByRole("button", { name: "Report this message" })).toBeNull();
  });

  it("sends the reason and the block, and shows the server's own answer", async () => {
    reportMessageAction.mockResolvedValue({ ok: true, message: "Reported and blocked. The tutor can no longer message you here." });
    view(thread("tutoring", [incoming]));

    fireEvent.click(screen.getByRole("button", { name: "Report this message" }));
    const send = screen.getByRole("button", { name: /Send report/ });
    // Nothing chosen yet: the server would refuse, so the button is off.
    expect((send as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByLabelText("Asking to move off IBGram or swap contact details"));
    fireEvent.click(screen.getByLabelText(/Also block Vikram/));
    fireEvent.click(screen.getByRole("button", { name: /Report and block/ }));

    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Reported and blocked/));
    expect(reportMessageAction).toHaveBeenCalledWith({
      messageId: "m1",
      reason: "contact-sharing",
      note: "",
      block: true,
    });
  });

  it("keeps “something else” switched off until it says what happened", () => {
    view(thread("tutoring", [incoming]));
    fireEvent.click(screen.getByRole("button", { name: "Report this message" }));
    fireEvent.click(screen.getByLabelText("Something else"));

    const send = screen.getByRole("button", { name: /Send report/ }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("What happened?"), { target: { value: "He asked where I live" } });
    expect(send.disabled).toBe(false);
  });

  it("offers no block on a line that is not from the other person", () => {
    view(thread("tutoring", [fromOps]));
    fireEvent.click(screen.getByRole("button", { name: "Report this message" }));
    expect(screen.queryByLabelText(/Also block/)).toBeNull();
  });

  it("says the report did not go when the action itself fails", async () => {
    reportMessageAction.mockRejectedValue(new Error("network"));
    view(thread("tutoring", [incoming]));

    fireEvent.click(screen.getByRole("button", { name: "Report this message" }));
    fireEvent.click(screen.getByLabelText("Spam or advertising"));
    fireEvent.click(screen.getByRole("button", { name: /Send report/ }));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/could not be sent/));
  });
});
