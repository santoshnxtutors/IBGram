"use client";

/**
 * Student dashboard — the shell (docs/designstudent.md §5).
 *
 * A white rail at and above 768px; five bottom tabs below it — Home, Classes,
 * Tutors, Messages and More. Content is capped and grows with the screen
 * (920 → 1100 → 1280px) so a 27-inch monitor never shows a thin column lost
 * in an empty field.
 *
 * ## Why Tutors is a tab now and Payments is not
 *
 * A 15-year-old picks a tutor and answers tutor proposals far more often than
 * they pay — usually a parent pays. Payment due dates still reach Home through
 * "Needs you", so nothing time-critical hides behind "More".
 *
 * ## "More"
 *
 * A native `<details>` in the tab bar, so it is keyboard- and screen-reader
 * correct without state, and opens upwards as a sheet. It holds Resources,
 * Payments, Account, the request form, IA / EE documents, help, the public
 * site and sign-out.
 *
 * NOTE: this file is `"use client"`. It must never value-import a module that
 * imports `server-only` — `import type` only. A value import here takes down
 * every page in the (dashboard) route group with a 500.
 */

import { useEffect, useState, type ComponentType, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "@/components/dashboard/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  CalendarDays,
  ExternalLink,
  FileText,
  Home,
  Library,
  LifeBuoy,
  LogOut,
  MessageSquare,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  UserPlus,
  UserRound,
  Users,
  UsersRound,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { logoutCurrentUser } from "@/lib/auth/useCurrentUser";
import { useUnreadCount } from "@/components/dashboard/Sidebar";

import { studentDisplay } from "./fonts";
import { ShellBell, useShellNotifications, type ShellNotifications } from "./shell-bell";

export type StudentDestination = {
  name: string;
  href: string;
  icon: ComponentType<{ className?: string }>;
  /** Shows the unread-message count. */
  badge?: boolean;
  /** What is inside, in a few words. */
  hint?: string;
  /**
   * A task inside this destination. Its page lights the destination on the
   * rail; the link to it lives in the destination's page header and in "More".
   */
  task?: StudentDestination;
  /** Announced but not built yet: a "Soon" tag beside the name. */
  soon?: boolean;
};

/**
 * In the shell because nothing else linked the request form: a family could
 * not find it, so no request was ever posted and every tutor's feed was empty.
 */
const ASK_FOR_A_TUTOR: StudentDestination = { name: "Ask for a tutor", href: "/student/requests", icon: UserPlus };

/**
 * The seven destinations, in order. Every href is a route that exists.
 *
 * `/student/schedule` rather than `/student/classes`: the route is linked from
 * emails, the tutor side and the marketing site. The LABEL is what a student
 * reads; the URL stays.
 */
export const STUDENT_NAV: StudentDestination[] = [
  { name: "Home", href: "/student", icon: Home, hint: "What happens next" },
  { name: "Classes", href: "/student/schedule", icon: CalendarDays, hint: "Upcoming, homework, progress" },
  // Mock papers, practice tests, question banks and planners: bought and used here.
  { name: "Resources", href: "/student/resources", icon: Library, hint: "Papers, mocks, practice tests" },
  { name: "Tutors", href: "/student/tutors", icon: Users, hint: "Yours, and finding more", task: ASK_FOR_A_TUTOR },
  { name: "Messages", href: "/student/messages", icon: MessageSquare, badge: true, hint: "Tutors and support" },
  { name: "Payments", href: "/student/payments", icon: Receipt, hint: "Packages and invoices" },
  { name: "Account", href: "/student/account", icon: UserRound, hint: "Profile, family, privacy" },
];

/** The four destinations that get a bottom tab; "More" is the fifth. */
export const STUDENT_TABS: StudentDestination[] = STUDENT_NAV.filter((item) =>
  ["/student", "/student/schedule", "/student/tutors", "/student/messages"].includes(item.href),
);

/** The destinations that live behind "More" on a phone. */
const MORE_DESTINATIONS: StudentDestination[] = STUDENT_NAV.filter((item) => !STUDENT_TABS.includes(item));

/** Everything in the "More" sheet above its footer: those, the request form, and IA / EE documents. */
const MORE_SHEET: StudentDestination[] = [
  ...MORE_DESTINATIONS,
  ASK_FOR_A_TUTOR,
  { name: "IA / EE documents", href: "/student/schedule/documents", icon: FileText },
];

/** Phase 14: the read-only portal for a parent or guardian linked to a child. */
const PARENT_VIEW: StudentDestination = { name: "Parent view", href: "/parent", icon: UsersRound };
const HELP: StudentDestination = { name: "Help & support", href: "/contact-us", icon: LifeBuoy };

/**
 * Not destinations. Reached from the rail footer and from "More". Parent view
 * is listed only for someone the parent portal has a child to show (W2);
 * everyone else would open it onto "No child is linked to this account yet".
 */
function secondaryLinks(parentView: boolean): StudentDestination[] {
  return parentView ? [PARENT_VIEW, HELP] : [HELP];
}

/**
 * Exact match for the root, so `/student/schedule` does not light Home too.
 *
 * The trailing slash is trimmed first because this app is configured with
 * `trailingSlash`, so every pathname arrives as `/student/payments/`.
 */
export function isStudentActive(href: string, pathname: string): boolean {
  const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (href === "/student") return path === "/student";
  return path === href || path.startsWith(`${href}/`);
}

/**
 * The unread count. Navy with white numerals — 15:1. The old badge was white
 * on the brand orange, 2.5:1, which fails WCAG at any size.
 */
function Badge({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span
      className={cn(
        "ac-num grid h-5 min-w-5 shrink-0 place-items-center rounded-full px-1.5 text-[11px] font-bold leading-none",
        className,
      )}
      style={{ background: "var(--st-badge)", color: "var(--ac-ink-on-fill)" }}
    >
      {count > 9 ? "9+" : count}
      <span className="sr-only"> unread</span>
    </span>
  );
}

/** "Soon", beside a destination that is announced but not built yet. Heard as "coming soon". */
function SoonTag() {
  return (
    <>
      <span
        aria-hidden
        className="shrink-0 rounded-full px-2 py-0.5 text-[length:var(--ac-text-xs)] font-bold leading-tight"
        style={{ background: "var(--ac-surface-2)", color: "var(--ac-navy-700)" }}
      >
        Soon
      </span>
      <span className="sr-only">, coming soon</span>
    </>
  );
}

function SignOut({ className }: { className?: string }) {
  return (
    <button
      type="button"
      onClick={async () => {
        await logoutCurrentUser();
        window.location.href = "/";
      }}
      className={cn(
        "flex min-h-11 w-full items-center gap-3 rounded-[var(--ac-radius-sm)] px-3 text-left font-semibold transition-colors hover:bg-[var(--ac-surface-2)]",
        className,
      )}
      style={{ color: "var(--ac-ink-2)" }}
    >
      <LogOut className="size-5 shrink-0" /> <span className="[html[data-ibg-rail=small]_&]:sr-only">Log out</span>
    </button>
  );
}

/**
 * The IBGram wordmark, as the public site sets it: "IB" in the brand orange,
 * "Gram" in the brand blue, bold and tight.
 *
 * The orange is a shade under the site's #e8780c: at 24px bold this is large
 * text, which needs 3:1, and #e8780c is 2.95:1 on white. `--st-logo-ib` is
 * 3.28:1 and reads as the same colour.
 */
function Wordmark({ className }: { className?: string }) {
  return (
    <Link
      href="/student/"
      aria-label="IBGram, student home"
      className={cn("inline-flex items-center text-2xl font-bold leading-none tracking-tight", className)}
      style={{ color: "var(--ac-navy-500)" }}
    >
      <span style={{ color: "var(--st-logo-ib)" }}>IB</span>Gram
    </Link>
  );
}

function initialsOf(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || "?"
  );
}

/**
 * The pages that honour `?child=` — a parent viewing one child's account.
 * Only these carry it; a page that ignores the parameter must not be handed one.
 */
const CHILD_AWARE = new Set(["/student/schedule", "/student/payments", "/student/account"]);

function useNavHref(): (href: string) => string {
  const child = useSearchParams()?.get("child");
  return (href) => (child && CHILD_AWARE.has(href) ? `${href}?child=${encodeURIComponent(child)}` : href);
}

/** The student's initials on the hero navy: the avatar in the rail card and the page header. */
function Initials({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className="grid size-9 shrink-0 place-items-center rounded-full text-[13px] font-bold"
      style={{ background: "var(--st-hero)", color: "var(--st-hero-ink)" }}
    >
      {initialsOf(name)}
    </span>
  );
}

/** The 248px rail. Hidden under 768px, where the bottom tabs take over. */
const RAIL_KEY = "ibg_rail_small";

/**
 * The side rail's slim mode: icons only, so pages get the width. It is a flag
 * on <html> (data-ibg-rail="small"), so the rail and the page's left padding
 * change together from plain CSS, and it is remembered on this device.
 */
function RailToggle() {
  const [small, setSmall] = useState(false);
  useEffect(() => {
    let on = false;
    try {
      on = window.localStorage.getItem(RAIL_KEY) === "1";
    } catch {
      on = false;
    }
    document.documentElement.toggleAttribute("data-ibg-rail", on);
    if (on) document.documentElement.setAttribute("data-ibg-rail", "small");
    void Promise.resolve().then(() => setSmall(on));
  }, []);
  const flip = () => {
    const on = !small;
    setSmall(on);
    if (on) document.documentElement.setAttribute("data-ibg-rail", "small");
    else document.documentElement.removeAttribute("data-ibg-rail");
    try {
      window.localStorage.setItem(RAIL_KEY, on ? "1" : "0");
    } catch {
      /* private mode: lasts for this page */
    }
  };
  const Icon = small ? PanelLeftOpen : PanelLeftClose;
  return (
    <button
      type="button"
      onClick={flip}
      aria-pressed={small}
      aria-label={small ? "Show the menu names" : "Make the menu slim"}
      title={small ? "Expand menu" : "Collapse menu"}
      className="grid size-9 shrink-0 place-items-center rounded-[var(--ac-radius-sm)] transition-colors hover:bg-[var(--ac-surface-2)]"
      style={{ color: "var(--ac-ink-3)" }}
    >
      <Icon className="size-5" />
    </button>
  );
}

export function StudentSideRail({
  name,
  unread,
  parentView = false,
}: {
  name: string;
  unread: number;
  parentView?: boolean;
}) {
  const pathname = usePathname();
  const hrefFor = useNavHref();

  return (
    <nav
      aria-label="Student"
      className="fixed inset-y-0 left-0 z-30 hidden w-62 flex-col border-r transition-[width] duration-200 md:flex [html[data-ibg-rail=small]_&]:w-[4.5rem] [html[data-ibg-focus]_&]:!hidden"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <div className="flex h-16 shrink-0 items-center gap-2 px-5 [html[data-ibg-rail=small]_&]:justify-center [html[data-ibg-rail=small]_&]:px-0">
        <Wordmark className="[html[data-ibg-rail=small]_&]:hidden" />
        <span className="ml-auto [html[data-ibg-rail=small]_&]:ml-0">
          <RailToggle />
        </span>
      </div>

      <div className="ac-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-2">
        <ul className="flex flex-col gap-1">
          {STUDENT_NAV.map((item) => {
            // The request form is Tutors' task, so its page lights Tutors.
            const active =
              isStudentActive(item.href, pathname) || (item.task ? isStudentActive(item.task.href, pathname) : false);
            return (
              <li key={item.href}>
                <Link
                  href={hrefFor(item.href)}
                  aria-current={active ? "page" : undefined}
                  // Hovering fetches the page's data, so the click lands on a filled page, not a skeleton.
                  unstable_dynamicOnHover
                  title={item.name}
                  className={cn(
                    "group relative flex min-h-11 items-center gap-3 rounded-[var(--ac-radius-sm)] px-3 transition-colors [html[data-ibg-rail=small]_&]:justify-center [html[data-ibg-rail=small]_&]:px-0",
                    !active && "hover:bg-[var(--ac-surface-2)]",
                  )}
                  style={
                    active
                      ? { background: "var(--ac-surface-2)", color: "var(--ac-navy-900)" }
                      : { color: "var(--ac-ink-2)" }
                  }
                >
                  <item.icon
                    className={cn("size-5 shrink-0", active ? "text-[var(--ac-navy-500)]" : "text-[var(--ac-ink-3)]")}
                  />
                  <span className={cn("min-w-0 flex-1 truncate [html[data-ibg-rail=small]_&]:sr-only", active ? "font-bold" : "font-semibold")}>{item.name}</span>
                  {item.soon && (
                    <span className="[html[data-ibg-rail=small]_&]:hidden">
                      <SoonTag />
                    </span>
                  )}
                  {item.badge && <Badge count={unread} className="[html[data-ibg-rail=small]_&]:absolute [html[data-ibg-rail=small]_&]:right-1 [html[data-ibg-rail=small]_&]:top-1" />}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="shrink-0 border-t p-3 [html[data-ibg-rail=small]_&]:p-2" style={{ borderColor: "var(--ac-line)" }}>
        {secondaryLinks(parentView).map((item) => (
          <Link
            key={item.href}
            href={hrefFor(item.href)}
            title={item.name}
            className="flex min-h-11 items-center gap-3 rounded-[var(--ac-radius-sm)] px-3 font-semibold transition-colors hover:bg-[var(--ac-surface-2)] [html[data-ibg-rail=small]_&]:justify-center [html[data-ibg-rail=small]_&]:px-0"
            style={{ color: "var(--ac-ink-2)" }}
          >
            <item.icon className="size-5 shrink-0" /> <span className="[html[data-ibg-rail=small]_&]:sr-only">{item.name}</span>
          </Link>
        ))}

        {/* The person, then the way out: the card opens Account, Log out sits under it. */}
        <div
          className="mt-2 rounded-[var(--ac-radius)] border p-1"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-canvas)" }}
        >
          <Link
            href={hrefFor("/student/account")}
            title="Your account"
            className="flex min-h-12 items-center gap-3 rounded-[var(--ac-radius-sm)] px-2 transition-colors hover:bg-[var(--ac-surface-2)] [html[data-ibg-rail=small]_&]:justify-center [html[data-ibg-rail=small]_&]:px-0"
          >
            <Initials name={name} />
            <span className="min-w-0 flex-1 [html[data-ibg-rail=small]_&]:sr-only">
              <span className="block truncate font-bold" style={{ color: "var(--ac-ink)" }}>
                {name}
              </span>
              <span className="block text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                Your account
              </span>
            </span>
          </Link>
          <SignOut className="[html[data-ibg-rail=small]_&]:justify-center [html[data-ibg-rail=small]_&]:px-0" />
        </div>
      </div>
    </nav>
  );
}

/**
 * The desktop page header: the bell and the avatar, top right, where students
 * expect them from every other app (§5.1). Not sticky, so it never fights the
 * jump bars for the top of the screen. Under 768px the mobile bar has the bell.
 */
function StudentPageHeader({
  name,
  bell,
  column = COLUMN,
}: {
  name: string;
  bell: { data: ShellNotifications | null; zone: string | null };
  column?: string;
}) {
  const hrefFor = useNavHref();
  return (
    <div className={cn(column, "hidden h-14 items-center justify-end gap-2 md:flex [html[data-ibg-focus]_&]:!hidden")}>
      <ShellBell data={bell.data} zone={bell.zone} panelId="student-notifications-header" />
      <Link
        href={hrefFor("/student/account")}
        aria-label={`Your account, ${name}`}
        className="grid size-11 place-items-center rounded-full transition-colors hover:bg-[var(--ac-surface-2)]"
      >
        <Initials name={name} />
      </Link>
    </div>
  );
}

/** Close the nearest `<details>` — after a link in it is followed, or on Escape. */
function closeDetails(node: HTMLElement | null) {
  node?.closest("details")?.removeAttribute("open");
}

/** Four tabs and "More", fixed to the bottom, clear of the home indicator. */
export function StudentBottomTabs({
  unread,
  name,
  parentView = false,
}: {
  unread: number;
  name?: string;
  parentView?: boolean;
}) {
  const pathname = usePathname();
  const hrefFor = useNavHref();
  const moreActive = MORE_DESTINATIONS.some((item) => isStudentActive(item.href, pathname)) ||
    isStudentActive(ASK_FOR_A_TUTOR.href, pathname);

  const onKeyDown = (event: KeyboardEvent<HTMLDetailsElement>) => {
    if (event.key !== "Escape") return;
    const details = event.currentTarget;
    if (!details.open) return;
    details.removeAttribute("open");
    details.querySelector("summary")?.focus();
  };

  const tabClass = "relative flex w-full flex-col items-center justify-center gap-1 px-1 pt-1.5";
  const sheetLink =
    "flex min-h-12 items-center gap-3 rounded-[var(--ac-radius-sm)] px-3 font-semibold transition-colors hover:bg-[var(--ac-surface-2)]";

  return (
    <nav
      aria-label="Student"
      className="fixed inset-x-0 bottom-0 z-40 border-t md:hidden [html[data-ibg-focus]_&]:hidden"
      style={{
        borderColor: "var(--ac-line)",
        background: "var(--ac-surface)",
        paddingBottom: "env(safe-area-inset-bottom)",
        boxShadow: "0 -4px 16px -8px rgba(15, 35, 80, 0.12)",
      }}
    >
      <ul className="grid grid-cols-5">
        {STUDENT_TABS.map((item) => {
          const active = isStudentActive(item.href, pathname);
          return (
            <li key={item.href} className="min-w-0">
              <Link
                href={hrefFor(item.href)}
                aria-current={active ? "page" : undefined}
                // Touching a tab fetches its data too (Next treats touchstart as hover).
                unstable_dynamicOnHover
                // The tab height is the token the Toast and the page padding
                // both read, so the three cannot drift apart.
                className={tabClass}
                style={{
                  minHeight: "var(--student-tabs-h)",
                  color: active ? "var(--ac-navy-900)" : "var(--ac-ink-3)",
                }}
              >
                <span
                  className="relative grid h-8 w-14 place-items-center rounded-full transition-colors"
                  style={active ? { background: "var(--ac-surface-2)", color: "var(--ac-navy-500)" } : undefined}
                >
                  <item.icon className="size-[22px]" />
                  {item.badge && <Badge count={unread} className="absolute -top-1 right-1.5 h-[18px] min-w-[18px] px-1" />}
                </span>
                <span className={cn("w-full truncate text-center text-[12px] leading-none", active ? "font-bold" : "font-semibold")}>
                  {item.name}
                </span>
              </Link>
            </li>
          );
        })}

        <li className="min-w-0">
          <details className="st-more" onKeyDown={onKeyDown}>
            <summary
              className={cn(tabClass, "cursor-pointer list-none")}
              style={{
                minHeight: "var(--student-tabs-h)",
                color: moreActive ? "var(--ac-navy-900)" : "var(--ac-ink-3)",
              }}
            >
              <span
                className="grid h-8 w-14 place-items-center rounded-full"
                style={moreActive ? { background: "var(--ac-surface-2)", color: "var(--ac-navy-500)" } : undefined}
              >
                <MoreHorizontal className="size-[22px]" />
              </span>
              <span className={cn("w-full truncate text-center text-[12px] leading-none", moreActive ? "font-bold" : "font-semibold")}>
                More
              </span>
            </summary>

            {/* Tapping outside the sheet closes it. */}
            <div
              aria-hidden
              className="st-more-backdrop fixed inset-0 z-40"
              style={{ background: "var(--ac-scrim)" }}
              onClick={(event) => closeDetails(event.currentTarget)}
            />

            <div
              className="st-more-sheet fixed inset-x-0 z-50 max-h-[72vh] overflow-y-auto rounded-t-[24px] border-t px-3 pb-3 pt-2"
              style={{
                bottom: "calc(var(--student-tabs-h) + env(safe-area-inset-bottom))",
                borderColor: "var(--ac-line)",
                background: "var(--ac-surface)",
                boxShadow: "var(--st-shadow-sheet)",
              }}
            >
              <span aria-hidden className="mx-auto mb-2 block h-1 w-10 rounded-full" style={{ background: "var(--ac-line-strong)" }} />
              {name && (
                <p className="px-3 pb-2 pt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                  Signed in as <span className="font-bold" style={{ color: "var(--ac-ink)" }}>{name}</span>
                </p>
              )}
              <ul className="flex flex-col gap-0.5">
                {MORE_SHEET.map(
                  (item) => {
                    const active = isStudentActive(item.href, pathname);
                    return (
                      <li key={item.href}>
                        <Link
                          href={hrefFor(item.href)}
                          aria-current={active ? "page" : undefined}
                          onClick={(event) => closeDetails(event.currentTarget)}
                          className={sheetLink}
                          style={
                            active
                              ? { background: "var(--ac-surface-2)", color: "var(--ac-navy-900)" }
                              : { color: "var(--ac-ink)" }
                          }
                        >
                          <item.icon className="size-5 shrink-0 text-[var(--ac-navy-500)]" />
                          <span className="min-w-0 flex-1 truncate">{item.name}</span>
                          {item.soon && <SoonTag />}
                        </Link>
                      </li>
                    );
                  },
                )}
              </ul>
              <div className="mt-2 border-t pt-2" style={{ borderColor: "var(--ac-line)" }}>
                {secondaryLinks(parentView).map((item) => (
                  <Link
                    key={item.href}
                    href={hrefFor(item.href)}
                    onClick={(event) => closeDetails(event.currentTarget)}
                    className={sheetLink}
                    style={{ color: "var(--ac-ink-2)" }}
                  >
                    <item.icon className="size-5 shrink-0" /> {item.name}
                  </Link>
                ))}
                <Link
                  href="/?site=1"
                  prefetch={false}
                  onClick={(event) => closeDetails(event.currentTarget)}
                  className={sheetLink}
                  style={{ color: "var(--ac-ink-2)" }}
                >
                  <ExternalLink className="size-5 shrink-0" /> Back to the site
                </Link>
                <SignOut className="min-h-12" />
              </div>
            </div>
          </details>
        </li>
      </ul>
    </nav>
  );
}

/** The mobile top bar: the wordmark and the bell. Everything else is in the tabs. */
function StudentMobileBar({ bell }: { bell: { data: ShellNotifications | null; zone: string | null } }) {
  return (
    // Solid, not frosted: a backdrop filter would make this bar the containing
    // block for the bell's full-screen click-catcher, and tapping outside the
    // open panel would stop closing it.
    <div
      className="sticky top-0 z-30 flex h-[var(--ac-bar-h)] items-center gap-3 border-b px-4 md:hidden [html[data-ibg-focus]_&]:hidden"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <Wordmark />
      <div className="ml-auto">
        <ShellBell data={bell.data} zone={bell.zone} panelId="student-notifications-bar" />
      </div>
    </div>
  );
}

/**
 * The width ladder: 920px, then 1100px from 1280px, then 1280px from 1600px —
 * the column grows so the gap beside it stays a margin, not an empty field.
 * Prose keeps its own measure (60ch) inside it. The page header shares it, so
 * the bell sits over the content's right edge.
 */
const COLUMN =
  "w-full max-w-[920px] px-4 md:px-8 min-[1280px]:mx-auto min-[1280px]:max-w-[1100px] min-[1600px]:max-w-[1280px]";

/**
 * A course you own is a workspace, not a page to read: it takes the width the
 * screen has (the questions, the topic list and the calculator all need it),
 * up to a limit where lines would get too long to scan.
 */
const WIDE_COLUMN = "w-full px-4 md:px-6 min-[1280px]:mx-auto min-[1280px]:max-w-[1560px] min-[1280px]:px-8 [html[data-ibg-focus]_&]:!max-w-none md:[html[data-ibg-focus]_&]:!px-5";
const WIDE_PAGE = /^\/student\/resources\/[^/]+/;

/**
 * The frame. `name` comes from the server layout, so the rail has a name on
 * the first paint instead of flashing a placeholder; so does `parentView`
 * (W2), which only the server can read.
 */
export function StudentShell({
  name,
  parentView = false,
  children,
}: {
  name: string;
  parentView?: boolean;
  children: ReactNode;
}) {
  const unread = useUnreadCount();
  // One read for both bells: only one of the two is visible at any width.
  const bell = useShellNotifications();
  const column = WIDE_PAGE.test(usePathname() ?? "") ? WIDE_COLUMN : COLUMN;

  return (
    <div className={cn("student-ui min-h-screen", studentDisplay.variable)} style={{ background: "var(--ac-canvas)" }}>
      <a href="#main" className="st-skip">
        Skip to content
      </a>
      <StudentSideRail name={name} unread={unread} parentView={parentView} />
      <div className="transition-[padding] duration-200 md:pl-62 md:[html[data-ibg-rail=small]_&]:pl-[4.5rem] md:[html[data-ibg-focus]_&]:!pl-0">
        <StudentMobileBar bell={bell} />
        <StudentPageHeader name={name} bell={bell} column={column} />
        {/**
         * `overflow-x-clip` contains the absolutely-positioned sr-only file
         * inputs the profile form uses, which otherwise stretch the page at
         * 360px. Clip, not hidden: `hidden` makes `main` a scroll container,
         * and then nothing inside it can stick — the jump bars, the Account
         * side list and the Profile save bar all stop following the page.
         *
         * The bottom padding is the tab height plus the home indicator plus
         * breathing room, from the same token the bar sets its height from,
         * so the last row of any page is never under the bar.
         */}
        <main
          id="main"
          tabIndex={-1}
          className={cn(column, "overflow-x-clip pt-5 outline-none md:pt-2")}
          style={{ paddingBottom: "calc(var(--student-tabs-h) + env(safe-area-inset-bottom) + 2.5rem)" }}
        >
          {children}
        </main>
      </div>
      <StudentBottomTabs unread={unread} name={name} parentView={parentView} />
    </div>
  );
}
