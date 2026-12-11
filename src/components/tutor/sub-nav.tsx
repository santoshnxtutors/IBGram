/**
 * One sub-nav for every tutor group with sibling pages (Classes, Work,
 * Earnings, Your profile): a sunk track of tabs under the page title.
 *
 * It wraps rather than scrolls. A strip that scrolls sideways at 360px hides
 * its last tab behind a gesture nobody discovers; on a phone each tab grows to
 * fill its row, so a wrapped strip still reads as one block.
 *
 * Presentational and directive-free, so a server page can render it with its
 * own counts; `GroupNav` is the client wrapper that works out the current tab.
 */
import Link from "next/link";

import { cn } from "@/lib/utils";

export type SubNavItem = { name: string; href: string; count?: number | null };

export function SubNav({
  label,
  items,
  current,
  className,
}: {
  label: string;
  items: ReadonlyArray<SubNavItem>;
  /** The href of the page being shown. */
  current: string | undefined;
  className?: string;
}) {
  return (
    <nav aria-label={label} className={cn("min-w-0", className)}>
      <ul
        className="flex flex-wrap gap-1 rounded-[calc(var(--ac-radius-sm)+4px)] p-1"
        style={{ background: "var(--ac-surface-2)" }}
      >
        {items.map((item) => {
          const active = item.href === current;
          return (
            <li key={item.href} className="flex flex-auto sm:flex-none">
              <Link
                href={`${item.href}/`}
                aria-current={active ? "page" : undefined}
                className="tu-row-link inline-flex min-h-10 w-full items-center justify-center gap-2 whitespace-nowrap rounded-[var(--ac-radius-sm)] px-3.5 text-[14px] font-semibold"
                style={
                  active
                    ? { background: "var(--ac-surface)", color: "var(--ac-navy-900)", boxShadow: "var(--tu-shadow-1), inset 0 -2px 0 var(--ac-navy-900)" }
                    : { color: "var(--ac-ink-2)" }
                }
              >
                {item.name}
                {typeof item.count === "number" && item.count > 0 && (
                  <span
                    className="ac-num grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[12px] leading-none"
                    style={{ background: "var(--tu-attention)", color: "var(--ac-ink)" }}
                  >
                    {item.count}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
