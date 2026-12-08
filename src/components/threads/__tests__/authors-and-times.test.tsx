import { render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { Viewer } from "@/lib/threads/types";

import { clock, dayLabel, type ThreadDetail, type ThreadMessage, type ThreadParticipantView } from "../types";

/**
 * Who each bubble is from, and when it says it was sent.
 *
 *   - An operations reply in a tutoring chat. The dashboards list only the two
 *     parties, so an unnamed line from a third sender sat on the tutor's side
 *     with no name: the family read operations' words as the tutor's.
 *   - Grouping by side rather than by sender. To staff every line is "not
 *     mine", so a tutor's answer under the student's question was grouped with
 *     it and lost its name.
 *   - Times on the server. The admin inbox draws its transcript there, in the
 *     server's time zone; the browser, in the reader's, disagreed and the page
 *     failed to hydrate. Times and day breaks wait for the browser.
 */

vi.mock("../report-action", () => ({ reportMessageAction: vi.fn() }));

const { ThreadView } = await import("../ThreadView");

const student: ThreadParticipantView = {
  userId: "u-student", role: "student", invisible: false, leftAt: null, name: "Asha Rao", avatarUrl: null,
};
const tutor: ThreadParticipantView = {
  userId: "u-tutor", role: "tutor", invisible: false, leftAt: null, name: "Vikram Mehta", avatarUrl: null,
};

const AT = "2026-11-12T10:00:00.000Z";

function msg(id: string, senderId: string, minute: number, over: Partial<ThreadMessage> = {}): ThreadMessage {
  return {
    id, senderId, body: `Line ${id}`, kind: "text",
    attachmentUrl: null, attachmentName: null, attachmentMime: null, attachmentSize: null,
    meta: null, createdAt: new Date(Date.parse(AT) + minute * 60_000).toISOString(),
    readAt: null, deletedAt: null, replyTo: null, mine: false,
    ...over,
  };
}

function thread(kind: string, participants: ThreadParticipantView[], messages: ThreadMessage[]): ThreadDetail {
  return { id: "t1", kind, subject: null, status: "active", permanent: false, participants, messages };
}

const asStudent: Viewer = { kind: "user", userId: "u-student" };
const asStaff: Viewer = {
  kind: "staff", userId: "u-ops", staffId: "s-ops", capabilities: new Set(["convos.view", "convos.send"]),
};

function pane(t: ThreadDetail, viewer: Viewer) {
  return <ThreadView thread={t} messages={t.messages} viewer={viewer} canSend={false} sendRefusal={null} />;
}

/** Author lines are `<p>`s inside the bubbles; the header's names are spans. */
const authorLines = (name: string) => screen.queryAllByText(name, { selector: "p" });

describe("who a bubble is from", () => {
  it("names an operations reply in a family's tutoring chat, even straight after the tutor's line", () => {
    const self = { ...student, isSelf: true };
    render(
      pane(
        thread("tutoring", [tutor, self], [
          msg("m1", "u-tutor", 0),
          msg("m2", "u-ops", 1, { kind: "system", body: "Priya from IB Gram operations joined this conversation." }),
          msg("m3", "u-ops", 2),
        ]),
        asStudent,
      ),
    );

    expect(authorLines("IB Gram operations")).toHaveLength(1);
    // A one-to-one chat: the tutor is in the header, not over every bubble.
    expect(authorLines("Vikram Mehta")).toHaveLength(0);
  });

  it("does not call anybody operations in a support thread, which already is the conversation with them", () => {
    render(pane(thread("support", [{ ...student, isSelf: true }], [msg("m1", "u-ops", 0)]), asStudent));
    expect(authorLines("IB Gram operations")).toHaveLength(0);
  });

  it("keeps each sender's name for staff when a tutor answers the student a minute later", () => {
    render(pane(thread("tutoring", [student, tutor], [msg("m1", "u-student", 0), msg("m2", "u-tutor", 1)]), asStaff));

    expect(authorLines("Asha Rao")).toHaveLength(1);
    expect(authorLines("Vikram Mehta")).toHaveLength(1);
  });

  it("still groups one sender's lines a moment apart", () => {
    render(pane(thread("tutoring", [student, tutor], [msg("m1", "u-tutor", 0), msg("m2", "u-tutor", 1)]), asStaff));
    expect(authorLines("Vikram Mehta")).toHaveLength(1);
  });
});

describe("when a bubble says it was sent", () => {
  const t = thread("tutoring", [student, tutor], [msg("m1", "u-tutor", 0)]);

  it("is left out of the server's HTML, which cannot know the reader's time zone", () => {
    const html = renderToString(pane(t, asStaff));

    expect(html).toContain("Line m1");
    expect(html).not.toContain(clock(t.messages[0]!.createdAt));
    expect(html).not.toContain(dayLabel(t.messages[0]!.createdAt));
  });

  it("is drawn in the browser, in the reader's own zone", () => {
    render(pane(t, asStaff));

    expect(screen.getByText(clock(t.messages[0]!.createdAt))).toBeTruthy();
    expect(screen.getByText(dayLabel(t.messages[0]!.createdAt))).toBeTruthy();
  });
});
