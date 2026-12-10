import Link from "next/link";

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader, AdminCard, AdminFilterBar, AdminPill, AdminStatusBadge, adminFilterHref } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import { getInternalLinks, getSeoHealth } from "../_lib/admin-data";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { offsetFor, parsePage, clampPage } from "../_ui/ledger-state";
import { loadOrphans } from "../seo/health/data";

type LinkRow = Awaited<ReturnType<typeof getInternalLinks>>[number];

const COLUMNS: Array<LedgerColumn<LinkRow>> = [
  { key: "source", header: "Source", primary: true, cell: (l) => l.sourceTitle },
  { key: "target", header: "Target", cell: (l) => l.targetUrl },
  { key: "anchor", header: "Anchor", cell: (l) => l.anchorText },
  { key: "type", header: "Type", cell: (l) => l.linkType },
  { key: "priority", header: "Priority", align: "right", cell: (l) => l.priority },
  { key: "crawlable", header: "Crawlable", cell: (l) => (l.isCrawlable ? "Yes" : "No") },
  { key: "follow", header: "Follow", cell: (l) => l.followStatus },
  {
    key: "status",
    header: "Status",
    cell: (l) => <AdminStatusBadge status={l.status === "approved" ? "published" : "review"} />,
  },
];

const BASE = "/admin/internal-links";

export const dynamic = "force-dynamic";

export default async function AdminInternalLinksPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // The whole internal link graph, broken links and pending approvals included.
  // It is SEO working data, and only seo.manage should see it.
  await requireCapability("seo.manage");
  const params = await searchParams;
  const one = (key: string) => {
    const value = params[key];
    return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
  };
  const q = one("q");
  const current = { q, only: one("only") };

  const [allLinks, seo, orphans] = await Promise.all([getInternalLinks(), getSeoHealth(), loadOrphans()]);
  const needle = q?.toLowerCase();

  const links = allLinks.filter((link) => {
    if (
      needle &&
      ![link.sourceTitle, link.targetUrl, link.anchorText, link.linkType, link.status]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(needle)
    ) {
      return false;
    }
    if (current.only === "broken" && link.isCrawlable) return false;
    if (current.only === "nofollow" && link.followStatus === "follow") return false;
    if (current.only === "pending" && link.status === "approved") return false;
    return true;
  });

  // This page used to render EVERY link across every page in one table. With
  // the site's ~20k pages that is hundreds of thousands of rows, which hung the
  // server on this route reproducibly. Only a page of rows is materialised now.
  const paged = clampPage(parsePage(params), links.length);
  const start = offsetFor(paged);
  const pageOfLinks = links.slice(start, start + paged.pageSize);

  const chip = (label: string, value: string) => ({
    label,
    href: adminFilterHref(BASE, { ...current, page: undefined }, "only", value),
    active: current.only === value,
  });
  return (
    <AdminShell>
      <AdminPageHeader eyebrow="Internal links" title="Internal Link Management" description="Audit source pages, target pages, anchor text, hierarchy, crawlability, follow state, broken links and approval status." />
      <AdminFilterBar
        action={BASE}
        query={q}
        placeholder="Search by source, target URL or anchor text"
        hidden={{ only: current.only }}
        filters={[chip("Broken", "broken"), chip("Nofollow", "nofollow"), chip("Pending", "pending")]}
      >
        <AdminPill>
          {links.length} / {allLinks.length}
        </AdminPill>
      </AdminFilterBar>
      <div className="grid gap-5 xl:grid-cols-[1fr_360px]">
        <Ledger
          caption="Internal links"
          columns={COLUMNS}
          rows={pageOfLinks}
          getRowKey={(link) => link.linkId}
          basePath={BASE}
          query={params}
          total={links.length}
          pageState={paged}
          empty={{
            title: "No internal link matches this search.",
            detail: "Clear the search or the filter chips above to widen it.",
          }}
        />
        <AdminCard>
          <h2 className="text-xl font-black text-[var(--ac-ink)]">Tools</h2>
          <div className="mt-3 space-y-3 text-sm text-[var(--ac-ink-2)]">
            {orphans.report ? (
              <div>
                <p className="font-semibold">
                  Orphan pages: {orphans.report.orphans.length.toLocaleString()} of{" "}
                  {orphans.report.total.toLocaleString()} sitemap pages have no inbound link
                </p>
                {orphans.report.bySet[0] && orphans.report.bySet[0].orphans > 0 && (
                  <p className="mt-1">
                    Most in /{orphans.report.bySet[0].set}/: {orphans.report.bySet[0].orphans.toLocaleString()} of{" "}
                    {orphans.report.bySet[0].total.toLocaleString()}
                  </p>
                )}
                <p className="mt-1 text-xs text-[var(--ac-ink-3)]">From the last site crawl. {orphans.age?.label}</p>
                <p className="mt-1 flex flex-wrap gap-x-3">
                  <Link href="/admin/seo/health#orphans" className="text-[var(--ac-azure-600)] underline">
                    List by set
                  </Link>
                  <a href="/admin/seo/health/orphans" download className="text-[var(--ac-azure-600)] underline">
                    Download CSV
                  </a>
                </p>
              </div>
            ) : (
              <p>Orphan pages: unknown. {orphans.detail}</p>
            )}
            <p className="font-semibold">Broken links on record: {seo.brokenInternalLinks.length.toLocaleString()}</p>
            <p className="font-semibold">
              Indexable pages with fewer than 3 outbound links on record: {seo.weakInternalLinks.length.toLocaleString()}
            </p>
          </div>
        </AdminCard>
      </div>
    </AdminShell>
  );
}


