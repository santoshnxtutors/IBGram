import Link from "next/link";

import { prisma } from "@/lib/db";

/**
 * The tabs across every Resources admin page, with the two counts that say
 * there is work waiting: questions awaiting review, and open mistake reports.
 * A count that cannot be read shows nothing rather than failing the page.
 */

const TABS = [
  { key: "overview", href: "/admin/resources", label: "Shelf" },
  { key: "tree", href: "/admin/resources/tree", label: "Tree" },
  { key: "questions", href: "/admin/resources/questions", label: "Questions" },
  { key: "review", href: "/admin/resources/review", label: "Review queue" },
  { key: "reports", href: "/admin/resources/reports", label: "Reports" },
  { key: "licences", href: "/admin/resources/licences", label: "Team licences" },
  { key: "trials", href: "/admin/resources/trials", label: "Trials" },
  { key: "fair-use", href: "/admin/resources/fair-use", label: "Fair use" },
] as const;

export type ResourcesTab = (typeof TABS)[number]["key"];

export async function ResourcesNav({ active }: { active: ResourcesTab }) {
  const [review, reports, licences] = await Promise.all([
    prisma.resQuestion.count({ where: { status: { in: ["checked", "approved"] } } }).catch(() => null),
    prisma.resReport.count({ where: { status: "open" } }).catch(() => null),
    // Schools whose proof is waiting for a check.
    prisma.resOrg.count({ where: { status: "pending" } }).catch(() => null),
  ]);
  const badge: Partial<Record<ResourcesTab, number | null>> = { review, reports, licences };

  return (
    <nav aria-label="Resources sections" className="-mt-2 mb-1 flex flex-wrap gap-1.5 border-b pb-3" style={{ borderColor: "var(--ac-line)" }}>
      {TABS.map((tab) => {
        const on = tab.key === active;
        const count = badge[tab.key];
        return (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={on ? "page" : undefined}
            className="inline-flex h-9 items-center gap-2 rounded-[var(--ac-radius-sm)] px-3.5 text-sm font-semibold transition-colors"
            style={on ? { background: "var(--ac-navy-900)", color: "var(--ac-ink-on-fill)" } : { color: "var(--ac-ink-2)" }}
          >
            {tab.label}
            {count ? (
              <span
                className="rounded-full px-1.5 py-px text-xs font-bold tabular-nums"
                style={on ? { background: "rgba(255,255,255,0.2)" } : { background: "var(--ac-warn-50)", color: "var(--ac-warn)" }}
              >
                {count}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
