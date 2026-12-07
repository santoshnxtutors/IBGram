/**
 * "Open Messages on this thread", written and read in one place.
 *
 * The links that name a thread are built all over the dashboard, and the page
 * that has to honour them is `DashboardThreads`. The two had already come
 * apart: the earnings query wrote `?thread=` while the chat read only `?c=`, so
 * "it is in your messages" opened whichever thread happened to be newest. Both
 * halves live here so they can only change together.
 *
 * No directive, on purpose. A `"use client"` module hands a server component a
 * reference rather than a function, and the tutor roster builds these hrefs on
 * the server.
 */

type Inbox = "/student/messages" | "/tutor/messages";

/** The thread when there is one, and the inbox when there is not — never a link to nothing. */
export function threadHref(inbox: Inbox, threadId: string | null | undefined): string {
  return threadId ? `${inbox}?thread=${encodeURIComponent(threadId)}` : inbox;
}

/**
 * The thread a freshly mounted chat opens, from the page's query string.
 *
 * `?c=` is still read because every chat email already sent says it
 * (`threadUrl` in `lib/chat/service.ts`), and the admin console writes it too.
 *
 * An id the viewer's own list does not hold — a thread they left, one closed on
 * the student's side, a link forwarded from somebody else — opens the newest
 * thread instead. The list is the authorisation: the detail request for any
 * other id fails, and the pane would sit in its loading state for good.
 *
 * ponytail: ids are matched as the list reports them, which for a tutoring
 * thread is `Conversation.id` until the §5.4 read flip. After the flip a link
 * built from a conversation id (the My tutors and roster links, and every
 * `?c=` email) opens the newest thread; step 5 has to bring a
 * conversation-to-thread lookup here.
 */
export function threadToOpen(search: string, ids: readonly string[]): string | null {
  const params = new URLSearchParams(search);
  const wanted = params.get("thread") ?? params.get("c");
  return wanted && ids.includes(wanted) ? wanted : (ids[0] ?? null);
}
