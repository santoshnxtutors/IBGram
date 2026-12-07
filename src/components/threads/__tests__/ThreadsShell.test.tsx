import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SEND_REFUSAL_MESSAGES, type Viewer } from "@/lib/threads/types";

import { ThreadsShell } from "../ThreadsShell";
import type { ThreadDetail, ThreadMessage, ThreadParticipantView, ThreadSummary } from "../types";

/**
 * The two things about this shell that a visual review cannot check.
 *
 * 1. An invisible operations observer must never reach the list a student is
 *    shown. That is a privacy rule, and the only way to see it fail by looking
 *    is to already have an observer sitting in a real thread.
 * 2. A composer that greys out must say why. The reason comes from the server
 *    contract's own `SEND_REFUSAL_MESSAGES`, so this also catches the two
 *    drifting apart.
 *
 * Rendering the shell at all is the third thing: it is the cheapest proof that
 * the five split components still compose, with no hook-order or import cycle
 * left behind by the refactor.
 */

const student: ThreadParticipantView = {
  userId: "u-student", role: "student", invisible: false, leftAt: null,
  name: "Asha Rao", avatarUrl: null,
};
const tutor: ThreadParticipantView = {
  userId: "u-tutor", role: "tutor", invisible: false, leftAt: null,
  name: "Vikram Mehta", avatarUrl: null,
};
const observer: ThreadParticipantView = {
  userId: "u-ops", role: "observer", invisible: true, leftAt: null,
  name: "Ops Desk", avatarUrl: null,
};

const participants = [student, tutor, observer];

const message: ThreadMessage = {
  id: "m1", senderId: "u-tutor", body: "See you at four.", kind: "text",
  attachmentUrl: null, attachmentName: null, attachmentMime: null, attachmentSize: null,
  meta: null, createdAt: new Date("2026-11-12T10:00:00Z").toISOString(),
  readAt: null, deletedAt: null, replyTo: null, mine: false,
};

const thread: ThreadDetail = {
  id: "t1", kind: "tutoring", subject: null, status: "active", permanent: true,
  participants, messages: [message],
};

const summary: ThreadSummary = {
  id: "t1", kind: "tutoring", subject: null, status: "active", permanent: true,
  lastMessageAt: message.createdAt, unread: 0, participants,
  preview: "See you at four.", previewMine: false,
};

const asStudent: Viewer = { kind: "user", userId: "u-student" };
const asOps: Viewer = {
  kind: "staff",
  userId: "u-admin",
  staffId: "s1",
  capabilities: new Set(["convos.view"]),
};

const noActions = {
  sendText: async () => {},
  sendFile: async () => {},
  deleteMessage: () => {},
  retryMessage: () => {},
  notifyTyping: () => {},
};

describe("ThreadsShell", () => {
  it("hides an invisible observer from the student and shows the thread", () => {
    render(
      <ThreadsShell
        viewerRole="student"
        viewer={asStudent}
        threads={[summary]}
        activeId="t1"
        onSelect={() => {}}
        thread={thread}
        messages={thread.messages}
        canSend
        sendRefusal={null}
        actions={noActions}
      />,
    );

    expect(screen.queryAllByText("Vikram Mehta").length).toBeGreaterThan(0);
    // Twice over: the list row's preview and the bubble itself.
    expect(screen.queryAllByText("See you at four.").length).toBe(2);
    // The privacy rule. Not a display preference.
    expect(screen.queryByText(/Ops Desk/)).toBeNull();
  });

  it("shows the observer to staff holding convos.view", () => {
    render(
      <ThreadsShell
        viewerRole="staff"
        viewer={asOps}
        threads={[summary]}
        activeId="t1"
        onSelect={() => {}}
        thread={thread}
        messages={thread.messages}
        canSend={false}
        sendRefusal="observer-cannot-send"
      />,
    );

    expect(screen.queryAllByText(/Ops Desk/).length).toBeGreaterThan(0);
  });

  it("explains a refused send instead of greying out silently", () => {
    render(
      <ThreadsShell
        viewerRole="staff"
        viewer={asOps}
        threads={[summary]}
        activeId="t1"
        onSelect={() => {}}
        thread={thread}
        messages={thread.messages}
        canSend={false}
        sendRefusal="observer-cannot-send"
      />,
    );

    expect(screen.getByText(SEND_REFUSAL_MESSAGES["observer-cannot-send"])).toBeTruthy();
    expect(screen.queryByPlaceholderText("Write a message…")).toBeNull();
  });

  it("offers a composer when the viewer may send", () => {
    render(
      <ThreadsShell
        viewerRole="tutor"
        viewer={{ kind: "user", userId: "u-tutor" }}
        threads={[summary]}
        activeId="t1"
        onSelect={() => {}}
        thread={thread}
        messages={thread.messages}
        canSend
        sendRefusal={null}
        actions={noActions}
      />,
    );

    expect(screen.getByPlaceholderText("Write a message…")).toBeTruthy();
  });
});
