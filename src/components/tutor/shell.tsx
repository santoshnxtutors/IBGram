"use client";

/**
 * Tutor dashboard — the shell ("Navy Desk", designteacher.md §5).
 *
 * A 248px navy rail at and above 768px, built from the GROUPS table in
 * `./nav`: seven groups, each opening to its sibling pages, so the rail reads
 * like the tabs of a desk planner. Under 768px a slim navy bar on top and five
 * tabs at the bottom (Today, Classes, Work, Messages, More); "More" is a native
 * `<details>` that opens a sheet with everything else, so no destination is
 * further than two taps.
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

import { useEffect, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { Link } from "@/components/dashboard/link";
import { usePathname } from "next/navigation";
import {
  ArrowUpRight,
  BookOpen,
  Briefcase,
  CalendarClock,
  ChevronDown,
  LifeBuoy,
  LogOut,
  Menu,
  MessageSquare,
  Settings,
  ShieldCheck,
  UserRound,
  Users,
  Wallet,
  X,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { logoutCurrentUser } from "@/lib/auth/useCurrentUser";
import { useUnreadCount } from "@/components/dashboard/Sidebar";

import { useSavedHideAmounts } from "./hide-amounts";
import { FOOTER_LINKS, GROUPS, TAB_KEYS, isActive, onPath, type NavGroup } from "./nav";

export { isActive } from "./nav";

type Icon = ComponentType<{ className?: string }>;

const ICONS: Record<NavGroup["key"], Icon> = {
  today: CalendarClock,
  classes: BookOpen,
  students: Users,
  work: Briefcase,
  messages: MessageSquare,
  earnings: Wallet,
  profile: UserRound,
};

const FOOTER_ICONS: Record<string, Icon> = {
  "/tutor/settings": Settings,
  "/tutor/policy": ShieldCheck,
  "/contact-us": LifeBuoy,
};

export type TutorDestination = {
  name: string;
  href: string;
  icon: Icon;
  badge?: boolean;
};

/** Every group, as a flat list (the e2e sweep mirrors this). */
export const TUTOR_NAV: TutorDestination[] = GROUPS.map((group) => ({
  name: group.name,
  href: group.href,
  icon: ICONS[group.key],
  badge: group.badge,
}));

/** The four phone tabs before "More". */
export const TUTOR_TABS: TutorDestination[] = TAB_KEYS.map((key) => {
  const group = GROUPS.find((item) => item.key === key)!;
  return { name: group.name, href: group.href, icon: ICONS[key], badge: group.badge };
});

/* ------------------------------------------------------------------ pieces */

/** The wordmark: orange "IB", white "Gram", on navy (6.1:1 and 15.3:1). */
function Wordmark({ className }: { className?: string }) {
  return (
    <Link
      href="/tutor/"
      aria-label="IBGram tutor home"
      className={cn("inline-flex items-baseline font-bold tracking-tight", className)}
      style={{ fontFamily: "var(--ac-font-display)", color: "var(--tu-rail-ink)" }}
    >
      <span style={{ color: "var(--tu-logo-ib)" }}>IB</span>Gram
    </Link>
  );
}

/** A count chip: orange fill, ink numerals (7.2:1). Never white on orange. */
function CountChip({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span
      className={cn(
        "ac-num grid h-5 min-w-5 shrink-0 place-items-center rounded-full px-1.5 text-[12px] font-semibold leading-none",
        className,
      )}
      style={{ background: "var(--tu-attention)", color: "var(--ac-ink)" }}
    >
      {count > 99 ? "99+" : count}
      <span className="sr-only"> unread</span>
    </span>
  );
}

function SignOut({ className, style }: { className?: string; style?: CSSProperties }) {
  return (
    <button
      type="button"
      onClick={async () => {
        await logoutCurrentUser();
        window.location.href = "/";
      }}
      className={cn("flex w-full items-center gap-3 text-left font-medium", className)}
      style={style}
    >
      <LogOut className="size-[18px] shrink-0" aria-hidden /> Log out
    </button>
  );
}

/* ------------------------------------------------------------------ desktop rail */

const RAIL_ROW = "tu-rail-link relative flex min-h-10 items-center gap-3 rounded-[var(--ac-radius-sm)] px-3 text-[14px] font-medium";

function RailGroup({ group, pathname, unread }: { group: NavGroup; pathname: string; unread: number }) {
  const active = isActive(group.href, pathname);
  const [open, setOpen] = useState(active);
  // Follow the reader: a group opens when they arrive in it (adjusted during
  // render, not in an effect, so there is no second paint).
  const [wasActive, setWasActive] = useState(active);
  if (active !== wasActive) {
    setWasActive(active);
    if (active) setOpen(true);
  }

  const Icon = ICONS[group.key];
  const listId = `rail-${group.key}`;
  const expanded = Boolean(group.children) && open;

  return (
    <li>
      <div className="flex items-center gap-0.5">
        <Link
          href={`${group.href}/`}
          aria-current={active && !group.children ? "page" : undefined}
          unstable_dynamicOnHover
          className={cn(RAIL_ROW, "min-w-0 flex-1")}
          style={
            active
              ? { background: "var(--tu-rail-active)", color: "var(--tu-rail-ink)" }
              : { color: "var(--tu-rail-ink-2)" }
          }
        >
          {active && (
            <span
              aria-hidden
              className="absolute inset-y-2 left-0 w-[3px] rounded-full"
              style={{ background: "var(--tu-rail-marker)" }}
            />
          )}
          <Icon className="size-[18px] shrink-0" />
          <span className="min-w-0 flex-1 truncate">{group.name}</span>
          {group.badge && <CountChip count={unread} />}
        </Link>
        {group.children && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={listId}
            aria-label={`${expanded ? "Hide" : "Show"} ${group.name} pages`}
            onClick={() => setOpen((value) => !value)}
            className="tu-rail-link grid size-10 shrink-0 place-items-center rounded-[var(--ac-radius-sm)]"
            style={{ color: "var(--tu-rail-label)" }}
          >
            <ChevronDown
              className="size-4 transition-transform duration-[var(--tu-dur)]"
              style={{ transform: expanded ? "rotate(180deg)" : undefined }}
              aria-hidden
            />
          </button>
        )}
      </div>
      {group.children && (
        <ul id={listId} hidden={!expanded} className="mb-1 ml-[21px] mt-0.5 border-l pl-3" style={{ borderColor: "var(--tu-rail-line)" }}>
          {group.children.map((child) => {
            const here = onPath(child.href, pathname);
            return (
              <li key={child.href}>
                <Link
                  href={`${child.href}/`}
                  aria-current={here ? "page" : undefined}
                  // Hovering fetches the page's data, so the click lands on a filled page, not a skeleton.
                  unstable_dynamicOnHover
                  className="tu-rail-link flex min-h-9 items-center rounded-[var(--ac-radius-sm)] px-3 text-[13.5px]"
                  style={
                    here
                      ? { color: "var(--tu-rail-ink)", fontWeight: 600, background: "var(--tu-rail-hover)" }
                      : { color: "var(--tu-rail-ink-2)" }
                  }
                >
                  <span className="min-w-0 truncate">{child.name}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

/** The 248px rail. Hidden under 768px, where the bottom tabs take over. */
export function SideRail({ name, unread }: { name: string; unread: number }) {
  const pathname = usePathname() ?? "/tutor";

  return (
    <nav
      aria-label="Tutor"
      className="tu-rail fixed inset-y-0 left-0 z-30 hidden w-[248px] flex-col md:flex"
      style={{ background: "var(--tu-rail)", color: "var(--tu-rail-ink)" }}
    >
      <div className="flex h-16 shrink-0 items-center px-5">
        <Wordmark className="text-[22px]" />
        <span className="ml-2 mt-1 text-[12px] font-semibold" style={{ color: "var(--tu-rail-label)" }}>
          Tutor
        </span>
      </div>

      <div className="ac-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        <ul className="flex flex-col gap-0.5">
          {GROUPS.map((group) => (
            <RailGroup key={group.key} group={group} pathname={pathname} unread={unread} />
          ))}
        </ul>
      </div>

      <div className="shrink-0 border-t px-3 py-3" style={{ borderColor: "var(--tu-rail-line)", background: "var(--tu-rail-2)" }}>
        <ul className="flex flex-col gap-0.5">
          {FOOTER_LINKS.map((item) => {
            const Icon = FOOTER_ICONS[item.href] ?? Settings;
            const here = !item.external && onPath(item.href, pathname);
            return (
              <li key={item.href}>
                <Link
                  href={item.external ? item.href : `${item.href}/`}
                  prefetch={item.external ? false : undefined}
                  aria-current={here ? "page" : undefined}
                  className={cn(RAIL_ROW, "min-h-9 text-[13.5px]")}
                  style={here ? { color: "var(--tu-rail-ink)", background: "var(--tu-rail-active)" } : { color: "var(--tu-rail-ink-2)" }}
                >
                  <Icon className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  {item.external && <ArrowUpRight className="size-3.5 shrink-0" aria-hidden />}
                </Link>
              </li>
            );
          })}
          <li>
            <SignOut className={cn(RAIL_ROW, "min-h-9 text-[13.5px]")} style={{ color: "var(--tu-rail-ink-2)" }} />
          </li>
        </ul>
        <p className="mt-2 truncate border-t px-3 pt-3 text-[13px]" style={{ borderColor: "var(--tu-rail-line)", color: "var(--tu-rail-label)" }}>
          Signed in as <span style={{ color: "var(--tu-rail-ink)" }}>{name}</span>
        </p>
      </div>
    </nav>
  );
}

/* ------------------------------------------------------------------ phone */

/** A link in the "More" sheet. */
function SheetLink({ href, children, here, onClick, external }: {
  href: string;
  children: ReactNode;
  here?: boolean;
  onClick: () => void;
  external?: boolean;
}) {
  return (
    <Link
      href={href}
      prefetch={external ? false : undefined}
      onClick={onClick}
      aria-current={here ? "page" : undefined}
      className="flex min-h-11 items-center gap-2 rounded-[var(--ac-radius-sm)] px-3 text-[15px] font-medium"
      style={here ? { background: "var(--ac-surface-2)", color: "var(--ac-navy-900)", fontWeight: 600 } : { color: "var(--ac-ink)" }}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {external && <ArrowUpRight className="size-4 shrink-0" style={{ color: "var(--ac-ink-3)" }} aria-hidden />}
    </Link>
  );
}

/** "More": a native <details> opening a sheet above the tabs. */
function MoreSheet({ pathname }: { pathname: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const close = () => ref.current?.removeAttribute("open");
  // Arriving somewhere closes the sheet, whatever was tapped.
  useEffect(() => {
    ref.current?.removeAttribute("open");
  }, [pathname]);

  const inSheet = GROUPS.filter((group) => !TAB_KEYS.includes(group.key));
  const lit = inSheet.some((group) => isActive(group.href, pathname)) || FOOTER_LINKS.some((item) => onPath(item.href, pathname));

  return (
    <details ref={ref} className="tu-more group h-full">
      <summary
        className="relative flex h-full min-h-14 cursor-pointer flex-col items-center justify-center gap-1 px-1 pt-1"
        style={{ color: lit ? "var(--ac-navy-900)" : "var(--ac-ink-3)" }}
      >
        {lit && <span aria-hidden className="absolute inset-x-4 top-0 h-[3px] rounded-b-full" style={{ background: "var(--ac-navy-900)" }} />}
        <Menu className="size-5 group-open:hidden" aria-hidden />
        <X className="hidden size-5 group-open:block" aria-hidden />
        <span className="text-[12px] font-semibold leading-none">More</span>
      </summary>

      <button
        type="button"
        tabIndex={-1}
        aria-label="Close More"
        onClick={close}
        className="tu-more-backdrop fixed inset-x-0 top-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-40 cursor-default"
        style={{ background: "rgba(11, 21, 48, 0.4)" }}
      />
      <div
        className="tu-more-sheet fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-50 max-h-[72vh] overflow-y-auto rounded-t-[16px] border-t px-3 pb-3 pt-2"
        style={{ background: "var(--ac-surface)", borderColor: "var(--ac-line)", boxShadow: "var(--tu-shadow-sheet)" }}
      >
        <span aria-hidden className="mx-auto mb-2 block h-1 w-10 rounded-full" style={{ background: "var(--ac-line-strong)" }} />
        {inSheet.map((group) => (
          <section key={group.key} className="border-b py-2 last:border-b-0" style={{ borderColor: "var(--ac-line)" }}>
            {group.children ? (
              <>
                <h2 className="px-3 pb-1 pt-1 text-[13px] font-semibold" style={{ color: "var(--ac-ink-3)" }}>
                  {group.name}
                </h2>
                <div className="grid grid-cols-2 gap-x-1">
                  {group.children.map((child) => (
                    <SheetLink key={child.href} href={`${child.href}/`} here={onPath(child.href, pathname)} onClick={close}>
                      {child.name}
                    </SheetLink>
                  ))}
                </div>
              </>
            ) : (
              <SheetLink href={`${group.href}/`} here={isActive(group.href, pathname)} onClick={close}>
                {group.name}
              </SheetLink>
            )}
          </section>
        ))}
        <div className="grid grid-cols-2 gap-x-1 border-t pt-2" style={{ borderColor: "var(--ac-line)" }}>
          {FOOTER_LINKS.map((item) => (
            <SheetLink
              key={item.href}
              href={item.external ? item.href : `${item.href}/`}
              external={item.external}
              here={!item.external && onPath(item.href, pathname)}
              onClick={close}
            >
              {item.name}
            </SheetLink>
          ))}
          <SheetLink href="/?site=1" external onClick={close}>
            Back to the site
          </SheetLink>
        </div>
        <SignOut
          className="mt-1 min-h-11 rounded-[var(--ac-radius-sm)] border px-3 text-[15px]"
          style={{ borderColor: "var(--ac-line)", color: "var(--ac-danger)" }}
        />
      </div>
    </details>
  );
}

/** Four tabs and "More", fixed to the bottom, clear of the home indicator. */
export function BottomTabs({ unread }: { unread: number }) {
  const pathname = usePathname() ?? "/tutor";

  return (
    <nav
      aria-label="Tutor"
      className="fixed inset-x-0 bottom-0 z-40 border-t md:hidden"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <ul className="grid h-14 grid-cols-5">
        {TUTOR_TABS.map((item) => {
          const active = isActive(item.href, pathname);
          return (
            <li key={item.href} className="min-w-0">
              <Link
                href={`${item.href}/`}
                aria-current={active ? "page" : undefined}
                unstable_dynamicOnHover
                className="relative flex h-full flex-col items-center justify-center gap-1 px-1 pt-1"
                style={{ color: active ? "var(--ac-navy-900)" : "var(--ac-ink-3)" }}
              >
                {active && (
                  <span aria-hidden className="absolute inset-x-4 top-0 h-[3px] rounded-b-full" style={{ background: "var(--ac-navy-900)" }} />
                )}
                <span className="relative">
                  <item.icon className="size-5" />
                  {item.badge && unread > 0 && (
                    <span
                      aria-hidden
                      className="absolute -right-1.5 -top-1 size-2.5 rounded-full ring-2 ring-white"
                      style={{ background: "var(--tu-attention)" }}
                    />
                  )}
                </span>
                <span className="w-full truncate text-center text-[12px] font-semibold leading-none">
                  {item.name}
                  {item.badge && unread > 0 && <span className="sr-only">, {unread} unread</span>}
                </span>
              </Link>
            </li>
          );
        })}
        <li className="min-w-0">
          <MoreSheet pathname={pathname} />
        </li>
      </ul>
    </nav>
  );
}

/** The phone's top bar: the wordmark and who is signed in. */
function MobileBar({ name }: { name: string }) {
  return (
    <div
      className="sticky top-0 z-30 flex h-[52px] items-center gap-3 px-4 md:hidden"
      style={{ background: "var(--tu-rail)" }}
    >
      <Wordmark className="text-[20px]" />
      <span className="min-w-0 flex-1 truncate text-right text-[13px] font-medium" style={{ color: "var(--tu-rail-ink-2)" }}>
        {name}
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ the frame */

/** Same rhythm as the student bell: read on mount, then at most once a minute. */
export const ALERT_REREAD_MS = 60_000;

/** Unread in-app notifications (document decisions, payouts, demos, reviews). */
function useAlertCount(): number {
  const pathname = usePathname();
  const [count, setCount] = useState(0);
  const askedAt = useRef(0);
  useEffect(() => {
    const now = Date.now();
    if (now - askedAt.current < ALERT_REREAD_MS) return;
    askedAt.current = now;
    let active = true;
    fetch("/api/tutor/alerts/", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { unread?: number } | null) => {
        if (typeof body?.unread !== "number") {
          askedAt.current = 0;
          return;
        }
        if (active) setCount(body.unread);
      })
      .catch(() => {
        askedAt.current = 0;
      });
    return () => {
      active = false;
    };
  }, [pathname]);
  return count;
}

/**
 * The frame. `name` comes from the server layout, so the rail has a name on
 * the first paint instead of flashing a placeholder.
 */
export function TutorShell({ name, children }: { name: string; children: ReactNode }) {
  // One badge on Messages for both halves of the inbox: threads and alerts.
  const unread = useUnreadCount() + useAlertCount();
  useSavedHideAmounts();

  return (
    <div className="tutor-ui min-h-screen" style={{ background: "var(--ac-canvas)" }}>
      <a href="#main" className="tu-skip">
        Skip to content
      </a>
      <SideRail name={name} unread={unread} />
      <div className="md:pl-[248px]">
        <MobileBar name={name} />
        {/* pb-28 clears the bottom tabs; overflow-x-hidden contains the
            absolutely-positioned sr-only file inputs the profile form uses,
            which otherwise stretch the page and leave a blank strip. */}
        <main
          id="main"
          tabIndex={-1}
          className="mx-auto w-full max-w-[1240px] overflow-x-hidden px-4 pb-28 pt-5 outline-none md:px-8 md:pb-14 md:pt-8"
        >
          {children}
        </main>
      </div>
      <BottomTabs unread={unread} />
    </div>
  );
}
