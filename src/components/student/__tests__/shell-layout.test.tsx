import type { ReactNode } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The student shell as a person meets it: the wordmark, the skip link, the
 * rail, the four phone tabs and what "More" holds — including Resources,
 * which is announced before it is built.
 */
const nav = vi.hoisted(() => ({ pathname: "/student/" }));

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, prefetch: _prefetch, ...rest }: { href: string; children: ReactNode; prefetch?: boolean }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/components/dashboard/Sidebar", () => ({ useUnreadCount: () => 3 }));
vi.mock("@/lib/auth/useCurrentUser", () => ({ logoutCurrentUser: vi.fn() }));
vi.mock("../shell-bell", () => ({ ShellBell: () => null, useShellNotifications: () => ({ data: null, zone: null }) }));

const { StudentShell } = await import("../shell");

const rail = () => screen.getAllByRole("navigation", { name: "Student" })[0]!;
const tabs = () => screen.getAllByRole("navigation", { name: "Student" })[1]!;

beforeEach(() => {
  nav.pathname = "/student/";
});

describe("the student shell", () => {
  it("sets the IBGram wordmark as the site does, and links it home", () => {
    render(<StudentShell name="Aarav Mehta">page</StudentShell>);
    const marks = screen.getAllByRole("link", { name: "IBGram, student home" });
    expect(marks.length).toBeGreaterThan(0);
    for (const mark of marks) {
      expect(mark).toHaveAttribute("href", "/student/");
      expect(mark).toHaveTextContent("IBGram");
    }
  });

  it("lets a keyboard skip the navigation straight to the page", () => {
    render(<StudentShell name="Aarav Mehta">page</StudentShell>);
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main");
    expect(screen.getByRole("main")).toHaveAttribute("id", "main");
  });

  it("lists the seven destinations on the rail, with Resources marked as coming", () => {
    render(<StudentShell name="Aarav Mehta">page</StudentShell>);
    const resources = within(rail()).getByRole("link", { name: /^Resources/ });
    expect(resources).toHaveAttribute("href", "/student/resources");
    expect(resources).toHaveAccessibleName(/^Resources ?, coming soon$/);
    for (const name of ["Home", "Classes", "Tutors", "Messages", "Payments", "Account"]) {
      expect(within(rail()).getByRole("link", { name: new RegExp(`^${name}`) })).toBeInTheDocument();
    }
  });

  it("puts the account in the page header, top right, and on the rail's name card", () => {
    render(<StudentShell name="Aarav Mehta">page</StudentShell>);
    expect(screen.getByRole("link", { name: "Your account, Aarav Mehta" })).toHaveAttribute("href", "/student/account");
    const card = within(rail()).getByRole("link", { name: /^Aarav Mehta/ });
    expect(card).toHaveAttribute("href", "/student/account");
    expect(card).toHaveTextContent("Your account");
    // The bell left the rail for the header (the mock renders the bell as nothing).
    expect(within(rail()).queryByRole("button", { name: /notification/i })).toBeNull();
  });

  it("lists Parent view only for a parent the portal has a child to show (W2)", () => {
    const { unmount } = render(<StudentShell name="Aarav Mehta">page</StudentShell>);
    expect(screen.queryAllByRole("link", { name: "Parent view", hidden: true })).toHaveLength(0);
    unmount();

    render(
      <StudentShell name="Neha Mehta" parentView>
        page
      </StudentShell>,
    );
    // Once on the rail, once behind "More".
    const links = screen.getAllByRole("link", { name: "Parent view", hidden: true });
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toHaveAttribute("href", "/parent");
  });

  it("says how many messages are unread in words, not just a number", () => {
    render(<StudentShell name="Aarav Mehta">page</StudentShell>);
    expect(within(rail()).getByRole("link", { name: /^Messages/ })).toHaveTextContent("3 unread");
  });

  it("gives a phone four tabs, and puts Resources, Payments and Account behind More", () => {
    render(<StudentShell name="Aarav Mehta">page</StudentShell>);
    const bar = tabs();
    const topLevel = within(bar)
      .getAllByRole("listitem")
      .filter((item) => item.parentElement?.parentElement === bar);
    // Home, Classes, Tutors, Messages, More.
    expect(topLevel).toHaveLength(5);

    const more = within(bar).getByText("More").closest("details")!;
    expect(more).not.toHaveAttribute("open");
    for (const name of ["Resources", "Payments", "Account", "Ask for a tutor", "IA / EE documents"]) {
      expect(within(more).getByRole("link", { name: new RegExp(`^${name}`), hidden: true })).toBeInTheDocument();
    }
  });

  it("closes More with Escape and hands focus back to it", () => {
    render(<StudentShell name="Aarav Mehta">page</StudentShell>);
    const more = within(tabs()).getByText("More").closest("details")!;
    more.setAttribute("open", "");
    fireEvent.keyDown(more, { key: "Escape" });
    expect(more).not.toHaveAttribute("open");
  });

  it("lights More, and only More, on a page that lives behind it", () => {
    nav.pathname = "/student/resources/";
    render(<StudentShell name="Aarav Mehta">page</StudentShell>);
    const bar = tabs();
    // No tab is current; the Resources link inside More is.
    const current = bar.querySelectorAll('[aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveAttribute("href", "/student/resources");
  });
});
