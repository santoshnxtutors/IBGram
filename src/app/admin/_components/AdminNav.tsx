"use client";

import {
  type ComponentType,
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  CreditCard,
  FileText,
  GraduationCap,
  Inbox,
  LayoutDashboard,
  MessagesSquare,
  Pin,
  ScrollText,
  Settings,
  TrendingUp,
  Users,
} from "lucide-react";

import {
  type NavItem,
  activeGroupId,
  breadcrumbsFor,
  isNavItemActive,
  visibleNavGroups,
} from "../_ui/nav";
import { saveRailPrefs, toggleRailGroup, useRailPrefs } from "../_ui/rail-prefs";

const GROUP_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  today: LayoutDashboard,
  people: Users,
  demand: Inbox,
  conversations: MessagesSquare,
  money: CreditCard,
  teaching: GraduationCap,
  content: FileText,
  growth: TrendingUp,
  logs: ScrollText,
  system: Settings,
};

/** What is waiting behind a rail item, keyed by its href (see `_lib/rail-counts.ts`). */
export type RailCountMap = Readonly<Record<string, { count: number; label: string }>>;

type PinnedView = { id: string; label: string; href: string; count: number | null };

/** The sum shown on a group: everything waiting anywhere inside it. */
export function groupWaiting(items: readonly Pick<NavItem, "href">[], counts: RailCountMap): number {
  return items.reduce((sum, item) => sum + (counts[item.href]?.count ?? 0), 0);
}

function CountBadge({ count, label }: { count: number; label: string }) {
  return (
    <span className="ac-data shrink-0 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
      {count > 999 ? "999+" : count}
      <span className="sr-only"> {label}</span>
    </span>
  );
}

const ACTIVE_ITEM = {
  borderColor: "var(--ac-azure-500)",
  background: "var(--ac-azure-50)",
  color: "var(--ac-navy-700)",
  fontWeight: 600,
} as const;

/**
 * The rail. Ten groups, and — unlike the old flat list — the item you are on is
 * visibly the item you are on: an azure wash plus a 2px left edge.
 *
 * Groups fold (and stay folded, per browser); a folded group still shows the
 * item you are on, so that promise holds. The desktop rail also folds to a
 * 56px strip of group icons, each opening its items beside the strip.
 */
export function AdminRail({
  onNavigate,
  held,
  pinned = [],
  counts = {},
  collapsible = false,
}: {
  onNavigate?: () => void;
  held: readonly string[];
  /** Saved views pinned to the rail, resolved with live counts by the shell. */
  pinned?: ReadonlyArray<PinnedView>;
  /** Live action counts, resolved by the shell for the items this person holds. */
  counts?: RailCountMap;
  /** The desktop rail, which may become the icon strip. The mobile sheet never does. */
  collapsible?: boolean;
}) {
  const pathname = usePathname() ?? "/admin";
  const openGroup = useMemo(() => activeGroupId(pathname), [pathname]);
  // Only what this person can open; the shell resolves `held` on the server.
  const groups = useMemo(() => visibleNavGroups(new Set(held)), [held]);
  const prefs = useRailPrefs();
  const compact = collapsible && prefs.compact;
  const [flyout, setFlyout] = useState<{ id: string; top: number } | null>(null);
  const nav = useRef<HTMLElement>(null);
  const uid = useId();

  // The strip's width is a token (tokens.css narrows --ac-rail-w under this
  // attribute), so the shell's aside and its content offset follow together.
  useEffect(() => {
    if (!collapsible) return;
    document.documentElement.setAttribute("data-ac-rail", compact ? "compact" : "full");
  }, [collapsible, compact]);

  // An open flyout closes on Escape or a click anywhere else.
  useEffect(() => {
    if (!flyout) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFlyout(null);
    };
    const onPointer = (event: PointerEvent) => {
      if (!nav.current?.contains(event.target as Node)) setFlyout(null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [flyout]);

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

  const navigate = () => {
    setFlyout(null);
    onNavigate?.();
  };

  const toggleFlyout = (id: string, button: HTMLElement) => {
    // Beside the icon, kept on screen: the flyout is position:fixed so the
    // rail's own scroll box cannot clip it.
    const top = Math.max(8, Math.min(button.getBoundingClientRect().top, window.innerHeight - 360));
    setFlyout((current) => (current?.id === id ? null : { id, top }));
  };

  const itemLink = (item: NavItem) => {
    const active = isNavItemActive(item, pathname);
    const waiting = counts[item.href];
    return (
      <li key={item.href}>
        <Link
          href={item.href}
          onClick={navigate}
          aria-current={active ? "page" : undefined}
          className="flex items-center justify-between gap-2 rounded-[var(--ac-radius-sm)] border-l-2 px-2.5 py-1.5 text-[length:var(--ac-text-sm)] transition-colors hover:bg-[var(--ac-azure-50)]"
          style={active ? ACTIVE_ITEM : { borderColor: "transparent", color: "var(--ac-ink-2)" }}
        >
          <span className="min-w-0 truncate">{item.label}</span>
          {waiting && <CountBadge count={waiting.count} label={waiting.label} />}
        </Link>
      </li>
    );
  };

  const pinnedLink = (view: PinnedView) => (
    <li key={view.id}>
      <Link
        href={view.href}
        onClick={navigate}
        className="flex items-center justify-between gap-2 rounded-[var(--ac-radius-sm)] border-l-2 border-transparent px-2.5 py-1.5 text-[length:var(--ac-text-sm)] transition-colors hover:bg-[var(--ac-azure-50)]"
        style={{ color: "var(--ac-ink-2)" }}
      >
        <span className="min-w-0 truncate">{view.label}</span>
        {view.count !== null && <CountBadge count={view.count} label="rows" />}
      </Link>
    </li>
  );

  const railToggle = collapsible && (
    <div className="shrink-0 border-t px-2 py-2" style={{ borderColor: "var(--ac-line)" }}>
      <button
        type="button"
        onClick={() => {
          setFlyout(null);
          saveRailPrefs({ ...prefs, compact: !compact });
        }}
        aria-label={compact ? "Expand the rail" : undefined}
        title={compact ? "Expand the rail" : undefined}
        className={`flex w-full items-center gap-2 rounded-[var(--ac-radius-sm)] py-1.5 text-[length:var(--ac-text-sm)] transition-colors hover:bg-[var(--ac-azure-50)] ${compact ? "justify-center px-0" : "px-2"}`}
        style={{ color: "var(--ac-ink-2)" }}
      >
        {compact ? <ChevronsRight aria-hidden className="size-4" /> : <ChevronsLeft aria-hidden className="size-4" />}
        {!compact && <span>Collapse rail</span>}
      </button>
    </div>
  );

  if (compact) {
    const flyoutPanel = (id: string, label: string, children: ReactNode) =>
      flyout?.id === id && (
        <div
          id={`${uid}-${id}`}
          role="region"
          aria-label={label}
          className="ac-scroll fixed left-[60px] z-40 max-h-[352px] w-60 overflow-y-auto rounded-[var(--ac-radius)] border p-2"
          style={{
            top: flyout.top,
            background: "var(--ac-surface)",
            borderColor: "var(--ac-line)",
            boxShadow: "var(--ac-shadow-overlay)",
          }}
        >
          <p className="ac-section px-2 py-1" style={{ fontWeight: 800, color: "var(--ac-ink)" }}>
            {label}
          </p>
          <ul className="mt-0.5">{children}</ul>
        </div>
      );

    const iconButton = (
      id: string,
      label: string,
      Icon: ComponentType<{ className?: string }>,
      waiting: number,
      current: boolean,
    ) => (
      <button
        type="button"
        onClick={(event) => toggleFlyout(id, event.currentTarget)}
        aria-expanded={flyout?.id === id}
        aria-controls={`${uid}-${id}`}
        aria-label={`${label}${waiting > 0 ? `, ${waiting} waiting` : ""}${current ? ", current section" : ""}`}
        title={label}
        className="relative grid size-10 place-items-center rounded-[var(--ac-radius-sm)] border-l-2 transition-colors hover:bg-[var(--ac-azure-50)]"
        style={current ? ACTIVE_ITEM : { borderColor: "transparent", color: "var(--ac-ink-2)" }}
      >
        <Icon aria-hidden className="size-4" />
        {waiting > 0 && (
          <span
            aria-hidden
            className="ac-num absolute -right-1 -top-1 min-w-[16px] rounded-full px-1 text-center text-[10px] font-semibold leading-4"
            style={{ background: "var(--ac-navy-700)", color: "var(--ac-ink-on-fill)" }}
          >
            {waiting > 99 ? "99+" : waiting}
          </span>
        )}
      </button>
    );

    return (
      <>
        <div className="shrink-0 px-2 pb-2 pt-3">
          <Link
            href="/admin/dashboard"
            onClick={navigate}
            aria-label="ibgram console home"
            className="grid place-items-center rounded-[var(--ac-radius)] py-2 transition-colors hover:bg-[var(--ac-azure-50)]"
          >
            <span
              aria-hidden
              className="grid size-8 place-items-center rounded-[var(--ac-radius-sm)] text-[13px] font-bold"
              style={{ background: "var(--ac-navy-700)", color: "var(--ac-ink-on-fill)" }}
            >
              ib
            </span>
          </Link>
        </div>

        <nav ref={nav} aria-label="Admin sections" className="ac-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          <ul className="flex flex-col items-center gap-1">
            {pinned.length > 0 && (
              <li>
                {iconButton("pinned", "Pinned views", Pin, 0, false)}
                {flyoutPanel("pinned", "Pinned", pinned.map(pinnedLink))}
              </li>
            )}
            {groups.map((group) => (
              <li key={group.id}>
                {iconButton(
                  group.id,
                  group.label,
                  GROUP_ICONS[group.id] ?? LayoutDashboard,
                  groupWaiting(group.items, counts),
                  openGroup === group.id,
                )}
                {flyoutPanel(group.id, group.label, group.items.map(itemLink))}
              </li>
            ))}
          </ul>
        </nav>
        {railToggle}
      </>
    );
  }

  return (
    <>
      <div className="shrink-0 px-3 pb-2 pt-3 pr-12 lg:pr-3">
        <Link
          href="/admin/dashboard"
          onClick={navigate}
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
            <ul className="mt-0.5">{pinned.map(pinnedLink)}</ul>
          </div>
        )}

        {groups.map((group) => {
          const Icon = GROUP_ICONS[group.id] ?? LayoutDashboard;
          const isOpen = openGroup === group.id;
          const expanded = !prefs.collapsed.includes(group.id);
          const waiting = groupWaiting(group.items, counts);
          // Folded, the group still lists the page you are on.
          const items = expanded ? group.items : group.items.filter((item) => isNavItemActive(item, pathname));

          return (
            <div key={group.id} className="mb-3">
              {/* Heavier and near-black, unlike the shared `.ac-section` label
                  (600 weight, --ac-ink-3): at 11px uppercase the muted grey
                  disappeared against the rail. --ac-ink is the darkest ink
                  token, so the colour still comes from the palette rather than
                  a hardcoded #000. Set inline rather than on `.ac-section` so
                  section labels elsewhere in the console are left alone; the
                  icon inherits this colour through currentColor. */}
              <button
                type="button"
                onClick={() => saveRailPrefs(toggleRailGroup(prefs, group.id))}
                aria-expanded={expanded}
                aria-controls={`${uid}-${group.id}`}
                className="ac-section flex w-full items-center gap-2 rounded-[var(--ac-radius-sm)] px-2 py-1 text-left transition-colors hover:bg-[var(--ac-azure-50)]"
                style={{ fontWeight: 800, color: "var(--ac-ink)" }}
              >
                <Icon aria-hidden className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{group.label}</span>
                {waiting > 0 && <CountBadge count={waiting} label="waiting" />}
                <ChevronDown
                  aria-hidden
                  className={`size-3.5 shrink-0 transition-transform ${expanded ? "" : "-rotate-90"}`}
                />
              </button>
              <ul id={`${uid}-${group.id}`} className="mt-0.5">
                {items.map(itemLink)}
              </ul>
              {isOpen && <span className="sr-only">Current section</span>}
            </div>
          );
        })}
      </nav>
      {railToggle}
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
