import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * "Ask for a tutor" in the shell.
 *
 * The request form existed for a whole wave with nothing linking to it, so no
 * family could find it and no tutor's feed ever had a request in it. The
 * first test fails if the link goes again.
 *
 * It is a task inside Tutors, not a destination of its own: the Tutors page
 * header carries it as its primary action (docs/designstudent.md §5.1), a
 * phone has it behind "More", and `e2e/student-shell.spec.ts` pins the tabs.
 * The second test holds the rail to one current link on the request page —
 * Tutors, whose task it is. Two lit links is as wrong as none.
 */
const nav = vi.hoisted(() => ({ pathname: "/student/", child: null as string | null }));

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.child ? `child=${nav.child}` : ""),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
// The unread poll and the logout call reach the network; neither is under test.
vi.mock("@/components/dashboard/Sidebar", () => ({ useUnreadCount: () => 0 }));
vi.mock("@/lib/auth/useCurrentUser", () => ({ logoutCurrentUser: vi.fn() }));
// The bell reads notifications through a server action; not under test here.
vi.mock("../shell-bell", () => ({ ShellBell: () => null, useShellNotifications: () => ({ data: null, zone: null }) }));

const { StudentShell, StudentSideRail, STUDENT_NAV, STUDENT_TABS } = await import("../shell");

beforeEach(() => {
  nav.pathname = "/student/";
  nav.child = null;
});

describe("Ask for a tutor", () => {
  it("is linked in More on a phone, without becoming a destination of its own", () => {
    const html = renderToStaticMarkup(<StudentShell name="Aarav">page</StudentShell>);

    // Behind "More" only: on a wide screen the Tutors page header carries it.
    expect(html.match(/href="\/student\/requests"/g)).toHaveLength(1);
    expect(STUDENT_NAV.map((item) => item.name)).toEqual([
      "Home",
      "Classes",
      "Resources",
      "Tutors",
      "Messages",
      "Payments",
      "Account",
    ]);
    // Home, Classes, Tutors, Messages — "More" is the fifth slot, not a destination.
    expect(STUDENT_TABS.map((tab) => tab.name)).toEqual(["Home", "Classes", "Tutors", "Messages"]);
  });

  it("lights Tutors, and only Tutors, on the rail when the family is on the request page", () => {
    // `trailingSlash` is on, so this is how the pathname really arrives.
    nav.pathname = "/student/requests/";

    const html = renderToStaticMarkup(<StudentSideRail name="Aarav" unread={0} />);
    const current = html.match(/<a [^>]*aria-current="page"[^>]*>/g) ?? [];

    expect(current).toHaveLength(1);
    expect(current[0]).toContain('href="/student/tutors"');
  });
});

describe("a parent viewing one child", () => {
  /**
   * The rail links were bare hrefs, so a parent who opened their child's
   * Classes and tapped Payments landed on their OWN payments page. The child
   * now travels with the pages that read it — and only those.
   */
  it("keeps ?child= on the pages that honour it", () => {
    nav.child = "c-1";
    const html = renderToStaticMarkup(<StudentShell name="Asha">page</StudentShell>);
    for (const page of ["/student/schedule", "/student/payments", "/student/account"]) {
      expect(html, `${page} dropped the child`).toContain(`href="${page}?child=c-1"`);
    }
  });

  it("does not hand it to a page that ignores it", () => {
    nav.child = "c-1";
    const html = renderToStaticMarkup(<StudentShell name="Asha">page</StudentShell>);
    expect(html).not.toContain("/student/messages?child=");
    expect(html).not.toContain("/student/tutors?child=");
  });
});
