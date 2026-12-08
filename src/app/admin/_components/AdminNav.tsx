"use client";

import { type ComponentType, Fragment, useLayoutEffect, useMemo, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ChevronRight,
  CreditCard,
  FileText,
  GraduationCap,
  Inbox,
  LayoutDashboard,
  Pin,
  ScrollText,
  Settings,
  TrendingUp,
  Users,
} from "lucide-react";

import { activeGroupId, breadcrumbsFor, isNavItemActive, visibleNavGroups } from "../_ui/nav";

const GROUP_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  today: LayoutDashboard,
  people: Users,
  demand: Inbox,
  money: CreditCard,
  teaching: GraduationCap,
  content: FileText,
  growth: TrendingUp,
  logs: ScrollText,
  system: Settings,
};

/**
 * The rail. Ten groups, and — unlike the old flat list — the item you are on is
 * visibly the item you are on: an azure wash plus a 2px left edge.
 */
export function AdminRail({
  onNavigate,
  held,
  pinned = [],
}: {
  onNavigate?: () => void;
  held: readonly string[];
  /** Saved views pinned to the rail, resolved with live counts by the shell. */
  pinned?: ReadonlyArray<{ id: string; label: string; href: string; count: number | null }>;
}) {
  const pathname = usePathname() ?? "/admin";
  const openGroup = useMemo(() => activeGroupId(pathname), [pathname]);
  // Only what this person can open; the shell resolves `held` on the server.
  const groups = useMemo(() => visibleNavGroups(new Set(held)), [held]);
  const nav = useRef<HTMLElement>(null);

  /**
   * Keep the rail where it was across navigations, and make sure the page you
   * are on is visible. Without this the rail re-rendered at scrollTop 0 on
   * every click, so picking "Payouts" threw you back to "Home" at the top.
   * Restores the last position first; only if the active item is then out of
   * view is it brought to near the top.
   */
  useLayoutEffect(() => {
    const el = nav.current;
    if (!el) return;
    // Storage throws in a private window with site data blocked; the rail then
    // just starts at the top.
    let saved = 0;
    try {
      saved = Number(sessionStorage.getItem("admin-rail-scroll"));
    } catch {
      saved = 0;
    }
    if (Number.isFinite(saved) && saved > 0) el.scrollTop = saved;
    const active = el.querySelector<HTMLElement>('[aria-current="page"]');
    if (active) {
      const top = active.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
      const visible = top >= el.scrollTop && top + active.offsetHeight <= el.scrollTop + el.clientHeight;
      if (!visible) el.scrollTop = Math.max(0, top - 48);
    }
    const remember = () => {
      try {
        sessionStorage.setItem("admin-rail-scroll", String(el.scrollTop));
      } catch {
        // Not remembered; nothing else depends on it.
      }
    };
    el.addEventListener("scroll", remember, { passive: true });
    return () => el.removeEventListener("scroll", remember);
  }, [pathname]);

  return (
    <>
      <div className="shrink-0 px-3 pb-2 pt-3 pr-12 lg:pr-3">
        <Link
          href="/admin/dashboard"
          onClick={onNavigate}
          className="flex items-center gap-2.5 rounded-[var(--ac-radius)] px-2 py-2 transition-colors hover:bg-[var(--ac-azure-50)]"
        >
          <span
            aria-hidden
            className="grid size-8 shrink-0 place-items-center rounded-[var(--ac-radius-sm)] text-[13px] font-bold"
            style={{ background: "var(--ac-navy-700)", color: "var(--ac-ink-on-fill)" }}
          >
            ib
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[length:var(--ac-text-base)] font-semibold" style={{ color: "var(--ac-navy-900)" }}>
              ibgram
            </span>
            <span className="ac-section block truncate">Console</span>
          </span>
        </Link>
      </div>

      <nav ref={nav} aria-label="Admin sections" className="ac-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {pinned.length > 0 && (
          <div className="mb-3">
            <p className="ac-section flex items-center gap-2 px-2 py-1" style={{ fontWeight: 800, color: "var(--ac-ink)" }}>
              <Pin aria-hidden className="size-3.5" />
              Pinned
            </p>
            <ul className="mt-0.5">
              {pinned.map((view) => (
                <li key={view.id}>
                  <Link
                    href={view.href}
                    onClick={onNavigate}
                    className="flex items-center justify-between gap-2 rounded-[var(--ac-radius-sm)] border-l-2 border-transparent px-2.5 py-1.5 text-[length:var(--ac-text-sm)] transition-colors hover:bg-[var(--ac-azure-50)]"
                    style={{ color: "var(--ac-ink-2)" }}
                  >
                    <span className="min-w-0 truncate">{view.label}</span>
                    {view.count !== null && (
                      <span className="ac-data shrink-0 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                        {view.count}
                        <span className="sr-only"> rows</span>
                      </span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}

        {groups.map((group) => {
          const Icon = GROUP_ICONS[group.id] ?? LayoutDashboard;
          const isOpen = openGroup === group.id;

          return (
            <div key={group.id} className="mb-3">
              {/* Heavier and near-black, unlike the shared `.ac-section` label
                  (600 weight, --ac-ink-3): at 11px uppercase the muted grey
                  disappeared against the rail. --ac-ink is the darkest ink
                  token, so the colour still comes from the palette rather than
                  a hardcoded #000. Set inline rather than on `.ac-section` so
                  section labels elsewhere in the console are left alone; the
                  icon inherits this colour through currentColor. */}
              <p
                className="ac-section flex items-center gap-2 px-2 py-1"
                style={{ fontWeight: 800, color: "var(--ac-ink)" }}
              >
                <Icon aria-hidden className="size-3.5" />
                {group.label}
              </p>
              <ul className="mt-0.5">
                {group.items.map((item) => {
                  const active = isNavItemActive(item, pathname);
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        onClick={onNavigate}
                        aria-current={active ? "page" : undefined}
                        className="block rounded-[var(--ac-radius-sm)] border-l-2 px-2.5 py-1.5 text-[length:var(--ac-text-sm)] transition-colors"
                        style={
                          active
                            ? {
                                borderColor: "var(--ac-azure-500)",
                                background: "var(--ac-azure-50)",
                                color: "var(--ac-navy-700)",
                                fontWeight: 600,
                              }
                            : { borderColor: "transparent", color: "var(--ac-ink-2)" }
                        }
                      >
                        {item.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
              {isOpen && <span className="sr-only">Current section</span>}
            </div>
          );
        })}
      </nav>
    </>
  );
}

/** Breadcrumbs derived from the route. The old shell hardcoded "Admin › Operations". */
export function AdminBreadcrumbs() {
  const pathname = usePathname() ?? "/admin";
  const crumbs = useMemo(() => breadcrumbsFor(pathname), [pathname]);

  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[length:var(--ac-text-sm)]">
      {crumbs.map((crumb, index) => (
        <Fragment key={`${crumb.label}-${index}`}>
          {index > 0 && (
            <ChevronRight aria-hidden className="size-3.5 shrink-0" style={{ color: "var(--ac-ink-3)" }} />
          )}
          {crumb.href ? (
            <Link href={crumb.href} className="truncate" style={{ color: "var(--ac-ink-2)" }}>
              {crumb.label}
            </Link>
          ) : (
            <span
              className="truncate"
              style={{ color: index === crumbs.length - 1 ? "var(--ac-ink)" : "var(--ac-ink-2)" }}
              aria-current={index === crumbs.length - 1 ? "page" : undefined}
            >
              {crumb.label}
            </span>
          )}
        </Fragment>
      ))}
    </nav>
  );
}
