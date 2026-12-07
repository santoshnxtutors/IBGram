"use client";

/**
 * Tutor dashboard — the shell (teacherplan.md §4.6).
 *
 * Bottom tabs under 768px, a 240px rail at and above it, content capped at
 * 1180px. The tabs are the five things a tutor touches daily; everything else
 * is one tap away behind "More", so no destination is further than two taps.
 *
 * Which shell a route gets is decided in
 * `components/dashboard/DashboardFrame.tsx`, not here: choosing between this
 * shell and the student one from inside this file makes a circular import
 * between two client modules, which resolves to `undefined` and renders as
 * "Element type is invalid".
 *
 * NOTE: this file is `"use client"`. It must never value-import a module that
 * imports `server-only` — `import type` only. A value import here takes down
 * every page in the (dashboard) route group with a 500.
 */

import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Briefcase,
  CalendarDays,
  CreditCard,
  ExternalLink,
  Gauge,
  LayoutDashboard,
  LifeBuoy,
  LogOut,
  MessageSquare,
  ScrollText,
  Settings,
  Star,
  UserRound,
  ShieldCheck,
  Users,
  Wallet,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { logoutCurrentUser } from "@/lib/auth/useCurrentUser";
import { useUnreadCount } from "@/components/dashboard/Sidebar";

export type TutorDestination = {
  name: string;
  href: string;
  icon: ComponentType<{ className?: string }>;
  /** Shows unread messages plus unread notifications. */
  badge?: boolean;
};

/** The rail, in the §5 order. Every href is a route that exists today. */
export const TUTOR_NAV: TutorDestination[] = [
  { name: "Today", href: "/tutor", icon: LayoutDashboard },
  /**
   * T2's work supply. Second, and inside the bottom five, because the plan
   * calls it "the gap most directly costing money today": an unanswered demo
   * request is a family waiting, and a tutor who cannot reach one in a tap
   * does not answer it the same day.
   *
   * It takes the tab Earnings had. Earnings keeps its place in the rail and
   * joins TUTOR_SECONDARY, so it is still two taps on a phone — and `/tutor`
   * already carries the pay strip, which links straight into it. Work supply
   * is a daily surface; a payout statement is a monthly one.
   */
  { name: "Work", href: "/tutor/work", icon: Briefcase },
  { name: "Classes", href: "/tutor/schedule", icon: CalendarDays },
  { name: "Students", href: "/tutor/students", icon: Users },
  { name: "Messages", href: "/tutor/messages", icon: MessageSquare, badge: true },
  { name: "Earnings", href: "/tutor/earnings", icon: Wallet },
  { name: "Reviews", href: "/tutor/reviews", icon: Star },
  // T5. A tutor who gets fewer students than someone else has no way to find
  // out why; this is the page that answers it, so it needs a door.
  { name: "Standing", href: "/tutor/standing", icon: Gauge },
  { name: "Profile", href: "/tutor/profile", icon: UserRound },
  { name: "Verification", href: "/tutor/verification", icon: ShieldCheck },
];

/**
 * The §4.6 five — the first five of the rail, in the same order, so a tutor
 * moving between phone and laptop is never relearning where things are.
 * Everything past five is reached from "More" and from Today.
 */
export const TUTOR_TABS: TutorDestination[] = TUTOR_NAV.slice(0, 5);

/**
 * The mobile "More" menu, and the thing that makes "every destination inside
 * two taps" true. Anything that leaves TUTOR_TABS has to arrive here:
 * appending to TUTOR_NAV alone puts a destination in the desktop rail and
 * nowhere a phone can reach it.
 */
const TUTOR_SECONDARY: TutorDestination[] = [
  { name: "Earnings", href: "/tutor/earnings", icon: Wallet },
  { name: "Reviews", href: "/tutor/reviews", icon: Star },
  { name: "Standing", href: "/tutor/standing", icon: Gauge },
  { name: "Profile", href: "/tutor/profile", icon: UserRound },
  { name: "Verification", href: "/tutor/verification", icon: ShieldCheck },
  { name: "Tutor policy", href: "/tutor/policy", icon: ScrollText },
  /**
   * Added here and NOT to TUTOR_NAV on purpose.
   *
   * TUTOR_TABS is the first five of TUTOR_NAV, so appending there is safe for
   * the bottom bar — but the rail's footer renders `TUTOR_SECONDARY.slice(3)`
   * as well as the whole of TUTOR_NAV above it, and a destination in both
   * lists appears twice in the same rail. One entry, at or after index 3,
   * reaches the desktop footer and the mobile "More" menu exactly once each.
   */
  { name: "Plan", href: "/tutor/plan", icon: CreditCard },
  { name: "Settings", href: "/tutor/settings", icon: Settings },
  { name: "Help & support", href: "/contact-us", icon: LifeBuoy },
];

/**
 * T2's four surfaces are siblings, not children of /tutor/work, so a plain
 * prefix test leaves the Work tab unlit on three of them — a tutor taps Work,
 * moves to Requests, and the bar tells them they are nowhere.
 */
const WORK_FAMILY: ReadonlySet<string> = new Set([
  "/tutor/work",
  "/tutor/requests",
  "/tutor/proposals",
  "/tutor/jobs",
]);

/** Exact match for the root so "/tutor/earnings" does not light "Today" too. */
export function isActive(href: string, pathname: string): boolean {
  if (href === "/tutor") return pathname === "/tutor" || pathname === "/tutor/";
  if (href === "/tutor/work") {
    const trimmed = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
    return WORK_FAMILY.has(trimmed);
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

function Badge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span
      className="ac-num grid min-w-[18px] shrink-0 place-items-center rounded-full px-1 text-[10px] font-semibold leading-[18px]"
      // `--ac-ink-on-fill` IS white, and saying so in a token is what keeps the
      // unread badge inside the palette the contrast tests can measure.
      style={{ background: "var(--ac-orange-500)", color: "var(--ac-ink-on-fill)" }}
    >
      {count > 9 ? "9+" : count}
    </span>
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
      className={cn("flex w-full items-center gap-3 rounded-[var(--ac-radius-sm)] px-3 py-2.5 text-left font-medium", className)}
      style={{ color: "var(--ac-ink-2)" }}
    >
      <LogOut className="size-4 shrink-0" /> Log out
    </button>
  );
}

/** The 240px rail. Hidden under 768px, where the bottom tabs take over. */
export function SideRail({ name, unread }: { name: string; unread: number }) {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Tutor"
      className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r md:flex"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <div className="flex h-[var(--ac-bar-h)] shrink-0 items-center border-b px-5" style={{ borderColor: "var(--ac-line)" }}>
        <Link href="/tutor/" className="text-lg font-bold tracking-tight" style={{ color: "var(--ac-navy-700)" }}>
          <span style={{ color: "var(--ac-warn)" }}>IB</span>Gram
        </Link>
      </div>

      <div className="ac-scroll min-h-0 flex-1 overflow-y-auto p-3">
        <p className="ac-section truncate px-3 pb-2 pt-1">{name}</p>
        <ul className="flex flex-col gap-0.5">
          {TUTOR_NAV.map((item) => {
            const active = isActive(item.href, pathname);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className="flex items-center gap-3 rounded-[var(--ac-radius-sm)] px-3 py-2.5 font-medium"
                  style={
                    active
                      ? { background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }
                      : { color: "var(--ac-ink-2)" }
                  }
                >
                  <item.icon className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  {item.badge && <Badge count={unread} />}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="shrink-0 border-t p-3" style={{ borderColor: "var(--ac-line)" }}>
        {TUTOR_SECONDARY.slice(3).map((item) => (
          <Link
            key={item.href}
            href={item.href}
            aria-current={isActive(item.href, pathname) ? "page" : undefined}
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
export function BottomTabs({ unread }: { unread: number }) {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Tutor"
      className="fixed inset-x-0 bottom-0 z-40 border-t md:hidden"
      style={{
        borderColor: "var(--ac-line)",
        background: "var(--ac-surface)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      <ul className="grid grid-cols-5">
        {TUTOR_TABS.map((item) => {
          const active = isActive(item.href, pathname);
          return (
            <li key={item.href} className="min-w-0">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                // 56px of height plus the 2px active rule: a thumb target that
                // clears the 44px minimum with the label still legible.
                className="relative flex min-h-14 flex-col items-center justify-center gap-1 px-1 pt-1"
                style={{ color: active ? "var(--ac-navy-500)" : "var(--ac-ink-3)" }}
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
                <span className="w-full truncate text-center text-[11px] font-semibold leading-none">{item.name}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * The mobile bar. "More" is a native `<details>` — keyboard reachable and
 * screen-reader correct without a line of state, and it is what keeps every
 * destination inside two taps.
 */
function MobileBar({ name }: { name: string }) {
  const close = (event: { currentTarget: HTMLElement }) =>
    event.currentTarget.closest("details")?.removeAttribute("open");

  return (
    <div
      className="sticky top-0 z-30 flex h-[var(--ac-bar-h)] items-center gap-3 border-b px-4 md:hidden"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <Link href="/tutor/" className="text-base font-bold tracking-tight" style={{ color: "var(--ac-navy-700)" }}>
        <span style={{ color: "var(--ac-warn)" }}>IB</span>Gram
      </Link>
      <span className="ac-section min-w-0 flex-1 truncate">{name}</span>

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
          {TUTOR_SECONDARY.map((item) => (
            <Link
              key={item.href}
              href={item.href}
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
/**
 * Unread in-app notifications (document decisions, payouts, demos, reviews).
 * Re-read on every navigation, which is when a tutor would look at the badge.
 */
function useAlertCount(): number {
  const pathname = usePathname();
  const [count, setCount] = useState(0);
  useEffect(() => {
    let active = true;
    fetch("/api/tutor/alerts/", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { unread?: number } | null) => {
        if (active && typeof body?.unread === "number") setCount(body.unread);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [pathname]);
  return count;
}

export function TutorShell({ name, children }: { name: string; children: ReactNode }) {
  // One badge on Messages for both halves of the inbox: threads and alerts.
  const unread = useUnreadCount() + useAlertCount();

  return (
    <div className="tutor-ui min-h-screen" style={{ background: "var(--ac-canvas)" }}>
      <SideRail name={name} unread={unread} />
      <div className="md:pl-60">
        <MobileBar name={name} />
        {/* pb-24 clears the bottom tabs; overflow-x-hidden contains the
            absolutely-positioned sr-only file inputs the profile form uses,
            which otherwise stretch the page and leave a blank strip. */}
        <main className="mx-auto w-full max-w-[1180px] overflow-x-hidden px-4 pb-24 pt-5 md:px-8 md:pb-12">{children}</main>
      </div>
      <BottomTabs unread={unread} />
    </div>
  );
}
