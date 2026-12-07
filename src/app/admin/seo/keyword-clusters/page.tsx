import Link from "next/link";

import { prisma } from "@/lib/db";

import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../../_lib/access";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { MetricRail, Panel, Section } from "../../_ui/page-shell";
import { StatusDot, Timestamp } from "../../_ui/marks";
import { ClusterForms } from "./ClusterForms";
import {
  CLUSTER_INTENTS,
  intentLabel,
  keywordCollisions,
  pagesTargeting,
} from "./shared";

export const dynamic = "force-dynamic";
export const metadata = { title: "Keyword clusters | IB Gram Admin" };

/**
 * What each group of pages is trying to rank for.
 *
 * The page this replaces rendered five hardcoded strings — "IB", "IGCSE",
 * "Gurugram", "Tutor profiles", "Programmes" — and matched them against
 * `GeneratedPage.title.includes(...)`. It read like a report and was a
 * constant: nothing could be added, nothing could be corrected, and the
 * `KeywordCluster` table it was named after was never queried once.
 *
 * This is the CRUD around that table, plus the two facts a cluster is only
 * worth keeping for:
 *
 *   1. **How many pages target it.** A cluster with no pages is a plan; a
 *      keyword with 400 pages is a cannibalisation risk.
 *   2. **Which clusters collide.** Two clusters claiming the same keyword
 *      means two sets of pages competing with each other, which is how a site
 *      ends up outranking itself with its weaker page.
 *
 * Both are computed from one `groupBy` over `GeneratedPage.primaryKeyword`
 * rather than a query per cluster.
 */

const PAGE_CAP = 200;

type ClusterRow = {
  id: string;
  name: string;
  slug: string;
  primaryKeyword: string;
  keywords: string[];
  intent: string | null;
  notes: string | null;
  updatedAt: Date;
  anchorCount: number;
  pageCount: number;
  collisions: string[];
};

/** Rule 12: every column declares a width, or none may. */
const COLUMNS: Array<LedgerColumn<ClusterRow>> = [
  {
    key: "name",
    header: "Cluster",
    width: "14rem",
    primary: true,
    cell: (row) => (
      <span>
        {row.name}
        <span className="ac-num block" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          /{row.slug}
        </span>
      </span>
    ),
  },
  { key: "primaryKeyword", header: "Primary keyword", width: "15rem", cell: (row) => row.primaryKeyword },
  { key: "intent", header: "Intent", width: "8.5rem", cell: (row) => intentLabel(row.intent) },
  {
    key: "keywords",
    header: "Secondary",
    width: "16rem",
    hideOnMobile: true,
    cell: (row) =>
      row.keywords.length === 0 ? (
        "—"
      ) : (
        // Clamped, not truncated to a count: the words themselves are what the
        // reader came for, and a bare "12" sends them to the edit form to see
        // any of them.
        <span className="line-clamp-2" title={row.keywords.join(", ")}>
          {row.keywords.join(", ")}
        </span>
      ),
  },
  {
    key: "pageCount",
    header: "Pages targeting",
    width: "8.5rem",
    align: "right",
    cell: (row) => row.pageCount,
  },
  {
    key: "anchorCount",
    header: "Anchors",
    width: "7rem",
    align: "right",
    cell: (row) =>
      row.anchorCount === 0 ? (
        "—"
      ) : (
        <Link href="/admin/seo/anchor-text" style={{ color: "var(--ac-navy-500)", textDecoration: "underline" }}>
          {row.anchorCount}
        </Link>
      ),
  },
  {
    key: "collisions",
    header: "Overlap",
    width: "9rem",
    cell: (row) =>
      row.collisions.length === 0 ? (
        <StatusDot tone="ok" label="Clear" />
      ) : (
        <span title={row.collisions.join("; ")}>
          <StatusDot tone="warn" label={`${row.collisions.length} shared`} />
        </span>
      ),
  },
  {
    key: "updatedAt",
    header: "Updated",
    width: "8rem",
    hideOnMobile: true,
    cell: (row) => <Timestamp value={row.updatedAt} />,
  },
];

export default async function KeywordClustersPage() {
  // The keyword targeting behind every page — competitive information, and it
  // was readable by any signed-in viewer who typed the URL.
  await requireCapability("seo.manage");

  let rows: ClusterRow[] = [];
  let loadError: string | null = null;
  let capped = false;

  try {
    const [clusters, keywordGroups] = await Promise.all([
      prisma.keywordCluster.findMany({
        orderBy: [{ name: "asc" }],
        take: PAGE_CAP + 1,
        select: {
          id: true,
          name: true,
          slug: true,
          primaryKeyword: true,
          keywords: true,
          intent: true,
          notes: true,
          updatedAt: true,
          _count: { select: { anchorVariants: true } },
        },
      }),
      prisma.generatedPage.groupBy({ by: ["primaryKeyword"], _count: { _all: true } }),
    ]);

    capped = clusters.length > PAGE_CAP;
    const visible = capped ? clusters.slice(0, PAGE_CAP) : clusters;

    const counts = new Map<string, number>();
    for (const group of keywordGroups) {
      const key = group.primaryKeyword.trim().toLowerCase();
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + group._count._all);
    }

    const collisions = keywordCollisions(visible);

    rows = visible.map((cluster) => ({
      id: cluster.id,
      name: cluster.name,
      slug: cluster.slug,
      primaryKeyword: cluster.primaryKeyword,
      keywords: cluster.keywords,
      intent: cluster.intent,
      notes: cluster.notes,
      updatedAt: cluster.updatedAt,
      anchorCount: cluster._count.anchorVariants,
      pageCount: pagesTargeting(cluster, counts),
      collisions: collisions.get(cluster.id) ?? [],
    }));
  } catch (caught) {
    loadError = isMissingTableError(caught)
      ? "Keyword clusters are not available on this environment yet — the migration has not run."
      : caught instanceof Error
        ? caught.message
        : "Could not load keyword clusters.";
  }

  const withPages = rows.filter((row) => row.pageCount > 0).length;
  const overlapping = rows.filter((row) => row.collisions.length > 0).length;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Growth"
        title="Keyword clusters"
        description="The keyword each group of pages is built to rank for. Page counts are pages whose PRIMARY keyword is one of the cluster's — a page is counted once, by the one keyword it is actually written for."
      />

      {loadError ? (
        <AdminEmptyState title="Keyword clusters unavailable" detail={loadError} />
      ) : (
        <>
          <MetricRail
            metrics={[
              { label: "Clusters", value: rows.length },
              { label: "With pages live", value: withPages },
              { label: "No page yet", value: rows.length - withPages },
              { label: "Sharing a keyword", value: overlapping },
              { label: "Anchor variants", value: rows.reduce((sum, row) => sum + row.anchorCount, 0), href: "/admin/seo/anchor-text" },
            ]}
          />

          {/* Rule 14: a capped list must say it is capped. */}
          {capped && (
            <Panel>
              <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
                Showing the first {PAGE_CAP} clusters by name. There are more — narrow the set by deleting
                clusters nothing targets, or ask for paging on this table.
              </p>
            </Panel>
          )}

          {overlapping > 0 && (
            <Panel className="mt-4">
              <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)", fontWeight: 600 }}>
                {overlapping} cluster{overlapping === 1 ? "" : "s"} share a keyword with another.
              </p>
              <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)", marginTop: "4px" }}>
                Two clusters chasing one phrase means two sets of pages competing with each other. Hover the
                Overlap cell to see which words, then move the keyword to whichever cluster should own it.
              </p>
            </Panel>
          )}

          <Section label="Clusters" className="mt-5">
            <Ledger
              caption="Keyword clusters"
              columns={COLUMNS}
              rows={rows}
              getRowKey={(row) => row.id}
              getRowState={(row) =>
                row.collisions.length > 0 ? "attention" : row.pageCount > 0 ? "active" : "idle"
              }
              empty={{
                title: "No keyword clusters yet",
                detail:
                  "A cluster records what a group of pages is built to rank for, and ties the anchor text that links to them. Add the first one below — start with the keyword that already has the most pages.",
              }}
            />
          </Section>

          <ClusterForms
            intents={CLUSTER_INTENTS.map((intent) => ({ value: intent.value, label: intent.label, detail: intent.detail }))}
            clusters={rows.map((row) => ({
              id: row.id,
              name: row.name,
              slug: row.slug,
              primaryKeyword: row.primaryKeyword,
              keywords: row.keywords,
              intent: row.intent ?? "",
              notes: row.notes ?? "",
              pageCount: row.pageCount,
              anchorCount: row.anchorCount,
            }))}
          />
        </>
      )}
    </AdminShell>
  );
}
