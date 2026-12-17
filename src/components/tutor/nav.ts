/**
 * The tutor dashboard's navigation, as data (designteacher.md §5).
 *
 * One table drives the desktop rail, the phone tabs, the "More" sheet and the
 * page sub-navs, so a destination added here appears everywhere it should and
 * nowhere twice. Pure: no React, no icons, so tests and the e2e list can read
 * it without pulling a client module in.
 */

export type NavLink = { name: string; href: string };

export type NavGroup = NavLink & {
  key: "today" | "classes" | "students" | "work" | "messages" | "earnings" | "profile";
  /** Shows unread messages plus unread notifications. */
  badge?: boolean;
  /** Sibling pages that light this group, shown as the group's sub-nav. */
  children?: NavLink[];
};

export const GROUPS: NavGroup[] = [
  { key: "today", name: "Today", href: "/tutor" },
  {
    key: "classes",
    name: "Classes",
    href: "/tutor/schedule",
    children: [
      { name: "Timetable", href: "/tutor/schedule" },
      { name: "Attendance", href: "/tutor/attendance" },
      { name: "Lesson notes", href: "/tutor/notes" },
      { name: "Homework", href: "/tutor/homework" },
      { name: "Availability", href: "/tutor/availability" },
      { name: "My library", href: "/tutor/library" },
      // Resources bought for several learners. Outside /tutor on purpose: schools and parents manage licences there too.
      { name: "Team licences", href: "/licences" },
    ],
  },
  { key: "students", name: "Students", href: "/tutor/students" },
  {
    key: "work",
    name: "Work",
    href: "/tutor/work",
    children: [
      { name: "Waiting on you", href: "/tutor/work" },
      { name: "Requests", href: "/tutor/requests" },
      { name: "Proposals", href: "/tutor/proposals" },
      { name: "Open roles", href: "/tutor/jobs" },
    ],
  },
  { key: "messages", name: "Messages", href: "/tutor/messages", badge: true },
  {
    key: "earnings",
    name: "Earnings",
    href: "/tutor/earnings",
    children: [
      { name: "Overview", href: "/tutor/earnings" },
      { name: "Statements & payouts", href: "/tutor/payouts" },
      { name: "Invoices", href: "/tutor/invoices" },
    ],
  },
  {
    key: "profile",
    name: "Your profile",
    href: "/tutor/profile",
    children: [
      { name: "Public profile", href: "/tutor/profile" },
      { name: "Reviews", href: "/tutor/reviews" },
      { name: "Standing", href: "/tutor/standing" },
      { name: "Verification", href: "/tutor/verification" },
      { name: "Plan", href: "/tutor/plan" },
    ],
  },
];

/** The rail's footer and the bottom of the "More" sheet. */
export const FOOTER_LINKS: (NavLink & { external?: boolean })[] = [
  { name: "Settings", href: "/tutor/settings" },
  { name: "Policy & security", href: "/tutor/policy" },
  { name: "Help & support", href: "/contact-us", external: true },
];

/** The phone's bottom tabs; the fifth cell is "More". */
export const TAB_KEYS: NavGroup["key"][] = ["today", "classes", "work", "messages"];

const trim = (path: string) => (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path);

/** A page is "at" a link when it is the link or below it. */
export function onPath(href: string, pathname: string): boolean {
  const path = trim(pathname);
  if (href === "/tutor") return path === "/tutor";
  return path === href || path.startsWith(`${href}/`);
}

/**
 * Whether a destination is lit. A group lights on its own page and on any of
 * its children, which are siblings, not sub-paths: Requests lives at
 * /tutor/requests, not /tutor/work/requests.
 */
export function isActive(href: string, pathname: string): boolean {
  const group = GROUPS.find((item) => item.href === href);
  if (group?.children) return group.children.some((child) => onPath(child.href, pathname)) || onPath(href, pathname);
  return onPath(href, pathname);
}

/** The group a page belongs to, for its sub-nav. */
export function groupOf(pathname: string): NavGroup | undefined {
  return GROUPS.find((group) => isActive(group.href, pathname));
}
