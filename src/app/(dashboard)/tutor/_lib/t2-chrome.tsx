/**
 * The frame the four work-supply surfaces share.
 *
 * Presentational and directive-free — the active tab arrives as a prop rather
 * than from `usePathname`, so this stays a server component and the four pages
 * do not pull a client boundary in for a row of links.
 *
 * It exists so each `page.tsx` is its own content and nothing else: a page
 * file may export only `default`, `metadata` and `dynamic`, so anything shared
 * between them has to live in a sibling anyway.
 */
import type { ReactNode } from "react";
import Link from "next/link";

import { EmptyInvite, PageTitle, tutorButton } from "@/components/tutor";

import type { WorkCounts } from "./t2-data";

export type WorkTab = "work" | "requests" | "proposals" | "jobs";

const TABS: ReadonlyArray<{ id: WorkTab; name: string; href: string }> = [
  { id: "work", name: "Waiting on you", href: "/tutor/work" },
  { id: "requests", name: "Requests", href: "/tutor/requests" },
  { id: "proposals", name: "Proposals", href: "/tutor/proposals" },
  { id: "jobs", name: "Roles", href: "/tutor/jobs" },
];

/**
 * `null` renders no number at all.
 *
 * A confident zero on a tab whose table has not been migrated is worse than a
 * blank: the tutor reads "nothing for me" and stops opening it.
 */
function countFor(tab: WorkTab, counts: WorkCounts | null): number | null {
  if (!counts) return null;
  if (tab === "work") return counts.demos;
  if (tab === "requests") return counts.requests;
  if (tab === "proposals") return counts.proposals;
  return counts.roles;
}

/**
 * The strip wraps rather than scrolls. A strip that scrolls sideways at 360px
 * hides its last tab behind a gesture nobody discovers.
 */
export function WorkTabs({ current, counts }: { current: WorkTab; counts: WorkCounts | null }) {
  return (
    <nav aria-label="Work supply" className="flex flex-wrap gap-1.5">
      {TABS.map((tab) => {
        const active = tab.id === current;
        const count = countFor(tab.id, counts);
        return (
          <Link
            key={tab.id}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className="inline-flex min-h-9 items-center gap-2 rounded-[var(--ac-radius-sm)] border px-3 font-semibold"
            style={
              active
                ? { background: "var(--ac-navy-500)", borderColor: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }
                : { background: "var(--ac-surface)", borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)" }
            }
          >
            {tab.name}
            {count !== null && count > 0 && (
              <span
                className="ac-num grid min-w-[18px] place-items-center rounded-full px-1 text-[11px] leading-[18px]"
                style={
                  active
                    ? { background: "rgba(255,255,255,0.22)", color: "var(--ac-ink-on-fill)" }
                    : { background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }
                }
              >
                {count}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}

/** Title, strip, content. The same three rows on all four surfaces. */
export function WorkFrame({
  current,
  counts,
  title,
  lede,
  actions,
  children,
}: {
  current: WorkTab;
  counts: WorkCounts | null;
  title: ReactNode;
  lede: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-6">
      <PageTitle title={title} lede={lede} actions={actions}>
        <WorkTabs current={current} counts={counts} />
      </PageTitle>
      {children}
    </div>
  );
}

/**
 * There is no tutor profile behind this login.
 *
 * Shown instead of an empty feed, because an empty feed tells a tutor the
 * platform has no work when in fact it has nowhere to send it.
 */
export function NoTutorYet({ current }: { current: WorkTab }) {
  return (
    <WorkFrame
      current={current}
      counts={null}
      title="Work"
      lede="Requests, proposals and open roles, in one place."
    >
      <EmptyInvite
        title="Create your tutor profile first"
        action={
          <Link href="/tutor/profile" {...tutorButton("primary")}>
            Start my profile
          </Link>
        }
      >
        Matching sends requests to tutors by subject, curriculum and area — none of which we know yet. Add them and
        this page starts filling in.
      </EmptyInvite>
    </WorkFrame>
  );
}
