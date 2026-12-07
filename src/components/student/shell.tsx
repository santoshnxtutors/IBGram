"use client";

/**
 * Student dashboard — the shell (studentplan.md §4.6).
 *
 * Bottom tabs under 768px, a 240px rail at and above it, content capped at
 * 920px and **left-aligned** — the plan is explicit that it is "not centred in
 * a wide empty field", which is what a `mx-auto` here would produce on a
 * 27-inch monitor.
 *
 * ## Why six destinations and five tabs
 *
 * §5: "Six destinations. A student should never need to learn a seventh." The
 * bottom bar carries five of them, and Tutors is reached from Home and from
 * Classes — §4.6 says so directly. Five tabs at 360px gives each one 72px,
 * which fits a 20px icon and an 11px label without truncating; six gives 60px
 * and "Payments" becomes "Paym…".
 *
 * Everything that is not a destination — Help, the public site, Log out —
 * lives behind "More", a native `<details>`, which is keyboard-reachable and
 * screen-reader correct without a line of state. So does "Ask for a tutor",
 * which is a task inside Tutors (§5: "find a tutor · proposals") rather than a
 * seventh destination; on the rail it hangs under Tutors.
 *
 * NOTE: this file is `"use client"`. It must never value-import a module that
 * imports `server-only` — `import type` only. A value import here takes down
 * every page in the (dashboard) route group with a 500.
 */

import type { ComponentType, ReactNode } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  CalendarDays,
  ExternalLink,
  Home,
  LifeBuoy,
  LogOut,
  MessageSquare,
  Receipt,
  UserPlus,
  UserRound,
  Users,
  UsersRound,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { logoutCurrentUser } from "@/lib/auth/useCurrentUser";
import { useUnreadCount } from "@/components/dashboard/Sidebar";

import { ShellBell, useShellNotifications, type ShellNotifications } from "./shell-bell";

export type StudentDestination = {
  name: string;
  href: string;
  icon: ComponentType<{ className?: string }>;
  /** Shows the unread-message count. */
  badge?: boolean;
  /** The §5 sub-destinations, for the rail's second line. */
  hint?: string;
  /** A task inside this destination, linked under it on the rail. */
  task?: StudentDestination;
};

/**
 * In the shell because nothing else linked the request form: a family could
 * not find it, so no request was ever posted and every tutor's feed was empty.
 */
const ASK_FOR_A_TUTOR: StudentDestination = { name: "Ask for a tutor", href: "/student/requests", icon: UserPlus };

/**
 * The §5 six, in order. Every href is a route that exists.
 *
 * `/student/schedule` rather than `/student/classes`: the route has existed
 * under that path since the first version of this dashboard and is linked from
 * emails, from the tutor side and from the marketing site. The LABEL is what a
 * student reads, and this plan renames the label, not the URL — a rename would
 * buy nothing and break live links.
 */
export const STUDENT_NAV: StudentDestination[] = [
  { name: "Home", href: "/student", icon: Home, hint: "What happens next" },
  { name: "Classes", href: "/student/schedule", icon: CalendarDays, hint: "Upcoming, past, homework" },
  { name: "Tutors", href: "/student/tutors", icon: Users, hint: "Yours, and finding more", task: ASK_FOR_A_TUTOR },
  { name: "Messages", href: "/student/messages", icon: MessageSquare, badge: true, hint: "Tutors and support" },
  { name: "Payments", href: "/student/payments", icon: Receipt, hint: "Packages and invoices" },
  { name: "Account", href: "/student/account", icon: UserRound, hint: "Profile, family, privacy" },
];

/**
 * The five tabs. §4.6 names them: "Home · Classes · Messages · Payments ·
 * Account. Tutors is reached from Home and from Classes."
 *
 * Built by filtering rather than by `slice`, so reordering the rail cannot
 * silently change which five a phone gets.
 */
export const STUDENT_TABS: StudentDestination[] = STUDENT_NAV.filter(
  (item) => item.href !== "/student/tutors",
);

/** Not destinations. Reached from the rail footer and from "More". */
const STUDENT_SECONDARY: StudentDestination[] = [
  // Phase 14: the read-only portal for a parent or guardian linked to a child.
  { name: "Parent view", href: "/parent", icon: UsersRound },
  { name: "Help & support", href: "/contact-us", icon: LifeBuoy },
];

/**
 * Exact match for the root, so `/student/schedule` does not light Home too.
 *
 * The trailing slash is trimmed first because this app is configured with
 * `trailingSlash`, so every pathname arrives as `/student/payments/` — a bare
 * `pathname === href` test therefore matches nothing at all, and the whole bar
 * renders unlit on every page.
 */
export function isStudentActive(href: string, pathname: string): boolean {
  const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (href === "/student") return path === "/student";
  return path === href || path.startsWith(`${href}/`);
}

function Badge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span
      className="ac-num grid min-w-[18px] shrink-0 place-items-center rounded-full px-1 text-[10px] font-semibold leading-[18px]"
      style={{ background: "var(--ac-orange-500)", color: "#fff" }}
    >
      {count > 9 ? "9+" : count}
    </span>
  );
}

/**
 * A task under its destination on the rail. Indented to the label's edge so it
 * reads as part of Tutors, and lit on its own page with `aria-current` — the
 * parent stays unlit there, so the rail never has two current links.
 */
function TaskLink({ task, active }: { task: StudentDestination; active: boolean }) {
  return (
    <Link
      href={task.href}
      aria-current={active ? "page" : undefined}
      className="ml-7 mt-0.5 flex items-center gap-2 rounded-[var(--ac-radius-sm)] px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold"
      style={
        active
          ? { background: "var(--ac-surface-2)", color: "var(--ac-navy-500)" }
          : { color: "var(--ac-ink-2)" }
      }
    >
      <task.icon className="size-4 shrink-0" />
      <span className="min-w-0 truncate">{task.name}</span>
    </Link>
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
        "flex w-full items-center gap-3 rounded-[var(--ac-radius-sm)] px-3 py-2.5 text-left font-medium",
        className,
      )}
      style={{ color: "var(--ac-ink-2)" }}
    >
      <LogOut className="size-4 shrink-0" /> Log out
    </button>
  );
}

function Wordmark({ className }: { className?: string }) {
  return (
    <Link href="/student/" className={cn("font-bold tracking-tight", className)} style={{ color: "var(--ac-navy-700)" }}>
      {/* --ac-warn, never --ac-orange-500: the brand orange is a FILL token and
          is roughly 2.3:1 on white, which is unreadable as text. */}
      <span style={{ color: "var(--ac-warn)" }}>IB</span>Gram
    </Link>
  );
}

/** The 240px rail. Hidden under 768px, where the bottom tabs take over. */
/**
 * The pages that honour `?child=` — a parent viewing one child's account.
 *
 * Without this, a parent who opened their child's Classes and then tapped
 * Payments landed on their OWN payments: the rail links were bare hrefs and the
 * child silently dropped. Only these three read `?child=`, so only these carry
 * it; a page that ignores the parameter must not be handed one.
 */
const CHILD_AWARE = new Set(["/student/schedule", "/student/payments", "/student/account"]);

function useNavHref(): (href: string) => string {
  const child = useSearchParams()?.get("child");
  return (href) => (child && CHILD_AWARE.has(href) ? `${href}?child=${encodeURIComponent(child)}` : href);
}

export function StudentSideRail({
  name,
  unread,
  bell,
}: {
  name: string;
  unread: number;
  bell?: { data: ShellNotifications | null; zone: string | null };
}) {
  const pathname = usePathname();
  const hrefFor = useNavHref();

  return (
    <nav
      aria-label="Student"
      className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r md:flex"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <div
        className="flex h-[var(--ac-bar-h)] shrink-0 items-center border-b px-5"
        style={{ borderColor: "var(--ac-line)" }}
      >
        <Wordmark className="text-lg" />
        {bell && (
          <div className="ml-auto">
            <ShellBell data={bell.data} zone={bell.zone} align="left" panelId="student-notifications-rail" />
          </div>
        )}
      </div>

      <div className="ac-scroll min-h-0 flex-1 overflow-y-auto p-3">
        <p className="ac-section truncate px-3 pb-2 pt-1">{name}</p>
        <ul className="flex flex-col gap-0.5">
          {STUDENT_NAV.map((item) => {
            const active = isStudentActive(item.href, pathname);
            const task = item.task;
            return (
              <li key={item.href}>
                <Link
                  href={hrefFor(item.href)}
                  aria-current={active ? "page" : undefined}
                  className="flex items-start gap-3 rounded-[var(--ac-radius-sm)] px-3 py-2.5"
                  style={
                    active
                      ? { background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }
                      : { color: "var(--ac-ink-2)" }
                  }
                >
                  <item.icon className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate font-semibold">{item.name}</span>
                      {item.badge && <Badge count={unread} />}
                    </span>
                    {/* The sub-destinations from §5, so the rail answers "is
                        what I want in here?" without a click. Dimmed on the
                        active row against the navy fill, not hidden — hiding
                        it makes the active row jump in height. */}
                    {item.hint && (
                      <span
                        className="mt-0.5 block truncate text-[length:var(--ac-text-xs)]"
                        style={{ color: active ? "rgba(255,255,255,0.78)" : "var(--ac-ink-3)" }}
                      >
                        {item.hint}
                      </span>
                    )}
                  </span>
                </Link>
                {task && <TaskLink task={task} active={isStudentActive(task.href, pathname)} />}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="shrink-0 border-t p-3" style={{ borderColor: "var(--ac-line)" }}>
        {STUDENT_SECONDARY.map((item) => (
          <Link
            key={item.href}
            href={hrefFor(item.href)}
            className="flex items-center gap-3 rounded-[var(--ac-radius-sm)] px-3 py-2.5 font-medium"
            style={{ color: "var(--ac-ink-2)" }}
          >
            <item.icon className="size-4 shrink-0" /> {item.name}
          </Link>
        ))}
        <SignOut />
      </div>
    </nav>
  );
}

/** Five tabs, fixed to the bottom, clear of the home indicator. */
export function StudentBottomTabs({ unread }: { unread: number }) {
  const pathname = usePathname();
  const hrefFor = useNavHref();

  return (
    <nav
      aria-label="Student"
      className="fixed inset-x-0 bottom-0 z-40 border-t md:hidden"
      style={{
        borderColor: "var(--ac-line)",
        background: "var(--ac-surface)",
        paddingBottom: "env(safe-area-inset-bottom)",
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
                // The tab height is the token the Toast and the page padding
                // both read, so the three cannot drift apart.
                className="relative flex flex-col items-center justify-center gap-1 px-1 pt-1"
                style={{
                  minHeight: "var(--student-tabs-h)",
                  color: active ? "var(--ac-navy-500)" : "var(--ac-ink-3)",
                }}
              >
                {active && (
                  <span
                    aria-hidden
                    className="absolute inset-x-3 top-0 h-[2px] rounded-full"
                    style={{ background: "var(--ac-navy-500)" }}
                  />
                )}
                <span className="relative">
                  <item.icon className="size-5" />
                  {item.badge && unread > 0 && (
                    <span
                      aria-hidden
                      className="absolute -right-1.5 -top-1 size-2 rounded-full"
                      style={{ background: "var(--ac-orange-500)" }}
                    />
                  )}
                </span>
                <span className="w-full truncate text-center text-[11px] font-semibold leading-none">
                  {item.name}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * The mobile top bar. Holds the one destination that is not a tab — Tutors —
 * and its task, plus help, the public site and sign-out.
 */
function StudentMobileBar({
  name,
  bell,
}: {
  name: string;
  bell: { data: ShellNotifications | null; zone: string | null };
}) {
  const hrefFor = useNavHref();
  const close = (event: { currentTarget: HTMLElement }) =>
    event.currentTarget.closest("details")?.removeAttribute("open");

  const extras: StudentDestination[] = [
    { name: "Tutors", href: "/student/tutors", icon: Users },
    ASK_FOR_A_TUTOR,
    ...STUDENT_SECONDARY,
  ];

  return (
    <div
      className="sticky top-0 z-30 flex h-[var(--ac-bar-h)] items-center gap-3 border-b px-4 md:hidden"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <Wordmark className="text-base" />
      <span className="ac-section min-w-0 flex-1 truncate">{name}</span>
      <ShellBell data={bell.data} zone={bell.zone} panelId="student-notifications-bar" />

      <details className="relative shrink-0">
        <summary
          className="flex min-h-9 cursor-pointer list-none items-center rounded-[var(--ac-radius-sm)] border px-3 font-semibold"
          style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)" }}
        >
          More
        </summary>
        <div
          className="absolute right-0 top-[calc(100%+6px)] z-50 w-56 rounded-[var(--ac-radius)] border p-1.5"
          style={{
            borderColor: "var(--ac-line)",
            background: "var(--ac-surface)",
            boxShadow: "var(--ac-shadow-overlay)",
          }}
        >
          {extras.map((item) => (
            <Link
              key={item.href}
              href={hrefFor(item.href)}
              onClick={close}
              className="flex items-center gap-3 rounded-[var(--ac-radius-sm)] px-3 py-2.5 font-medium"
              style={{ color: "var(--ac-ink-2)" }}
            >
              <item.icon className="size-4 shrink-0" /> {item.name}
            </Link>
          ))}
          <Link
            href="/?site=1"
            prefetch={false}
            onClick={close}
            className="flex items-center gap-3 rounded-[var(--ac-radius-sm)] px-3 py-2.5 font-medium"
            style={{ color: "var(--ac-ink-2)" }}
          >
            <ExternalLink className="size-4 shrink-0" /> Back to the site
          </Link>
          <SignOut />
        </div>
      </details>
    </div>
  );
}

/**
 * The frame. `name` comes from the server layout, so the rail has a name on
 * the first paint instead of flashing a placeholder.
 */
export function StudentShell({ name, children }: { name: string; children: ReactNode }) {
  const unread = useUnreadCount();
  // One read for both bells: only one of the two is visible at any width.
  const bell = useShellNotifications();

  return (
    <div className="student-ui min-h-screen" style={{ background: "var(--ac-canvas)" }}>
      <StudentSideRail name={name} unread={unread} bell={bell} />
      <div className="md:pl-60">
        <StudentMobileBar name={name} bell={bell} />
        {/**
         * The width ladder: 920px, then 1100px, then 1280px.
         *
         * §4.6 says "capped at 920px and left-aligned — not centred in a wide
         * empty field". That is exactly right at the 1440px the design was
         * drawn for: 240px of rail plus 920px of content leaves about 280px,
         * which reads as a margin.
         *
         * It is wrong at 1900px, and it was wrong in both directions before
         * this. Left-aligned it left ~770px of empty canvas down one side,
         * which reads as a page that failed to load. Centring it only split
         * the same emptiness into two ~385px gutters, which reads as a column
         * that is too narrow — because it was.
         *
         * The fix is not to move the 920px column around a space it cannot
         * fill. It is to let the column GROW, so the gap shrinks to something
         * that genuinely is a margin: at 1900px the content is 1280px wide
         * and the gutters are about 190px each.
         *
         * Why 1280 and not more: the work column, the metric rail and the
         * class rows all read fine wider, but prose does not — so `PageTitle`
         * already caps its lede at 62ch and keeps its own measure whatever
         * this does. Below 1280px nothing changes at all and the plan's
         * layout is exactly as specified.
         *
         * `overflow-x-hidden` contains the absolutely-positioned sr-only file
         * inputs the profile form uses, which otherwise stretch the page and
         * leave a blank strip to scroll through at 360px.
         *
         * The bottom padding is the tab height plus the home indicator plus
         * breathing room, read from the same token the bar sets its height
         * from, so the last row of any page is never under the bar. That token
         * collapses to 0 above 768px, where the bar is gone, so this one
         * expression is correct at every width without a second class.
         */}
        <main
          className="w-full max-w-[920px] overflow-x-hidden px-4 pt-5 md:px-8 min-[1280px]:mx-auto min-[1280px]:max-w-[1100px] min-[1600px]:max-w-[1280px]"
          style={{ paddingBottom: "calc(var(--student-tabs-h) + env(safe-area-inset-bottom) + 2rem)" }}
        >
          {children}
        </main>
      </div>
      <StudentBottomTabs unread={unread} />
    </div>
  );
}
