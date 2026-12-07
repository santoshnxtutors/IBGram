import { describe, expect, it } from "vitest";

import { threadHref, threadToOpen } from "../deep-link";

/**
 * A link that names a thread, and the chat that has to open it.
 *
 * The two halves are written in different folders and had already drifted:
 * the earnings query linked to `?thread=` while `DashboardThreads` read only
 * `?c=`, so every "it is in your messages" opened whichever thread was newest
 * and nothing failed. A screenshot of the inbox looks right either way — it
 * just shows the wrong person — which is why this is pinned here.
 */

/** The viewer's own list, newest first, as `/api/chat/conversations/` returns it. */
const LIST = ["newest", "priya", "ops-support"];

/** What `DashboardThreads` sees in `window.location.search` after following `href`. */
const searchOf = (href: string) => new URL(href, "https://www.ibgram.com").search;

describe("threadHref and threadToOpen", () => {
  it("open the thread the link was built for, not the newest one", () => {
    // The round trip, because the bug was the writer and the reader disagreeing
    // while each looked fine on its own.
    expect(threadToOpen(searchOf(threadHref("/student/messages", "priya")), LIST)).toBe("priya");
    expect(threadToOpen(searchOf(threadHref("/tutor/messages", "ops-support")), LIST)).toBe("ops-support");
  });

  it("survive the trailing slash next.config adds to every path", () => {
    // `trailingSlash: true` turns /tutor/messages?thread= into
    // /tutor/messages/?thread= on the way in. The query has to come through.
    expect(threadToOpen(searchOf("/tutor/messages/?thread=priya"), LIST)).toBe("priya");
  });

  it("still honour ?c=, which every chat email already sent carries", () => {
    // `threadUrl` in lib/chat/service.ts, and the admin console's links. Those
    // emails are in inboxes now; changing the reader must not strand them.
    expect(threadToOpen("?c=priya", LIST)).toBe("priya");
  });

  it("open the newest thread when the link names one the viewer is not in", () => {
    // A thread they left, one closed on the student's side, or a forwarded
    // link. The list is the authorisation: selecting anything outside it asks
    // the API for a thread it will refuse, and the pane spins for good.
    expect(threadToOpen("?thread=someone-elses", LIST)).toBe("newest");
    expect(threadToOpen("", LIST)).toBe("newest");
  });

  it("open nothing when there is nothing to open", () => {
    expect(threadToOpen("?thread=priya", [])).toBeNull();
  });

  it("send a tutor with no thread yet to the inbox rather than to a dead link", () => {
    // `MyTutor.conversationId` is null while no thread has been opened with
    // that tutor. `?thread=null` would be a link to a thread called "null".
    expect(threadHref("/student/messages", null)).toBe("/student/messages");
    expect(threadHref("/student/messages", undefined)).toBe("/student/messages");
  });
});
