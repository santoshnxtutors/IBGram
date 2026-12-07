import type { ReactNode } from "react";

import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { StatusDot, type DotTone } from "../../_ui/marks";
import { MetricRail, Panel, Section } from "../../_ui/page-shell";
import { BUILD_COMMAND, loadSeoHealth, type SeoHealth } from "./data";

export const dynamic = "force-dynamic";
export const metadata = { title: "SEO health | IB Gram Admin" };

/**
 * The internal-link graph and the four defects that keep pages out of the index.
 *
 * `src/lib/seo/orphans.ts` and `src/lib/seo/deploy-gap.ts` were written, tested
 * and then called by nothing for weeks. This is their surface, and the reason
 * it is one page rather than six is that the questions are not independent: a
 * set that is 94% orphaned, missing from the live site and sharing one H1 is
 * one broken template, and three separate pages would have shown it as three
 * unrelated numbers.
 *
 * Everything below the redirect board is as old as the nightly artefact, which
 * is why the freshness line is the first thing on the page and not a footnote.
 */

function Path({ value }: { value: string }) {
  return (
    <span className="ac-num" style={{ overflowWrap: "anywhere", color: "var(--ac-ink)" }}>
      {value}
    </span>
  );
}

/**
 * A sentence a board leads with. Never a number on its own.
 *
 * The severity word is spelled out beside the dot rather than left to the
 * colour: `StatusDot`'s own contract is that status never travels as colour
 * alone, so it survives a colour-blind reader and a screenshot.
 */
const SEVERITY: Record<DotTone, string> = {
  idle: "Note",
  info: "Note",
  ok: "Clear",
  warn: "Attention",
  danger: "Critical",
};

function Verdict({ children, tone = "idle" }: { children: ReactNode; tone?: DotTone }) {
  return (
    <div className="mb-3">
      <StatusDot tone={tone} label={SEVERITY[tone]} />
      <p className="mt-1 text-[length:var(--ac-text-sm)] leading-6" style={{ color: "var(--ac-ink-2)" }}>
        {children}
      </p>
    </div>
  );
}

/**
 * Rule 14 of this console, in one component.
 *
 * A truncated table that reads as complete has shipped here before. Every
 * capped list on this page says so, with the true total beside it.
 */
function Capped({ shown, total, noun }: { shown: number; total: number; noun: string }) {
  if (total <= shown) return null;
  return (
    <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
      Showing the first {shown.toLocaleString()} of {total.toLocaleString()} {noun}. This table is
      capped, not complete.
    </p>
  );
}

function Freshness({ health }: { health: SeoHealth }) {
  const { artefact, age, source } = health;

  if (artefact.state !== "ok" || !age) {
    return (
      <Panel className="mb-6">
        <p className="text-[length:var(--ac-text-base)] font-semibold" style={{ color: "var(--ac-ink)" }}>
          {artefact.state === "missing" ? "No link-graph artefact has been built" : "The link-graph artefact could not be read"}
        </p>
        <p className="mt-1 text-[length:var(--ac-text-sm)] leading-6" style={{ color: "var(--ac-ink-2)" }}>
          {artefact.detail}
        </p>
      </Panel>
    );
  }

  return (
    <Panel className="mb-6">
      <div className="min-w-0">
        <StatusDot tone={age.stale ? "warn" : "ok"} label={age.stale ? "Stale" : "Fresh"} />
        <p className="mt-1 text-[length:var(--ac-text-base)] font-semibold" style={{ color: "var(--ac-ink)" }}>
          {age.label}
        </p>
        <p className="mt-1 text-[length:var(--ac-text-sm)] leading-6" style={{ color: "var(--ac-ink-2)" }}>
          Every board below the redirect table is as old as this build. {source}
        </p>
        <p className="mt-1 text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-ink-3)" }}>
          {health.pagesCrawled.toLocaleString()} pages, {health.edges.toLocaleString()} internal links.
          Rebuild with <span className="ac-num">{BUILD_COMMAND}</span>.
        </p>
      </div>
    </Panel>
  );
}

/** One panel standing in for the five artefact-backed boards, so the command is said once. */
function NoArtefact({ health }: { health: SeoHealth }) {
  return (
    <Section label="Orphans, deploy gap, canonicals, duplicates and schema">
      <Panel>
        <p className="text-[length:var(--ac-text-base)] leading-6" style={{ color: "var(--ac-ink)" }}>
          These five boards all read the same nightly crawl, and it has not been built.
        </p>
        <p className="mt-2 text-[length:var(--ac-text-sm)] leading-6" style={{ color: "var(--ac-ink-2)" }}>
          {health.artefact.detail} The crawl is one request per sitemap URL, which is why it runs
          out of band instead of on this page: parsing the site&apos;s 310MB of page stores, or
          crawling its 9,496 sitemap URLs, inside a request would be an outage with a spinner on it.
        </p>
        <p className="mt-2 text-[length:var(--ac-text-sm)] leading-6" style={{ color: "var(--ac-ink-2)" }}>
          The redirect board below needs no artefact — it reads the code table and the database
          rules directly — so it is accurate right now.
        </p>
      </Panel>
    </Section>
  );
}

function OrphanBoard({ health }: { health: SeoHealth }) {
  const report = health.orphans;
  if (!report) return null;

  type SetRow = (typeof report.bySet)[number];
  const columns: LedgerColumn<SetRow>[] = [
    { key: "set", header: "Content set", width: "12rem", primary: true, cell: (row) => <Path value={`/${row.set}/`} /> },
    { key: "orphans", header: "Orphans", width: "6rem", align: "right", cell: (row) => <span className="ac-num">{row.orphans.toLocaleString()}</span> },
    { key: "total", header: "Pages", width: "6rem", align: "right", cell: (row) => <span className="ac-num">{row.total.toLocaleString()}</span> },
    {
      key: "percent",
      header: "Orphaned",
      width: "7rem",
      align: "right",
      cell: (row) => (
        <span className="ac-num" style={{ color: row.percent >= 50 ? "var(--ac-ink)" : "var(--ac-ink-2)", fontWeight: row.percent >= 50 ? 600 : 400 }}>
          {row.percent}%
        </span>
      ),
    },
  ];

  const worst = health.worstOrphanSet;
  const rows = report.bySet.filter((row) => row.orphans > 0);

  return (
    <Section label="Orphans — pages nothing links to">
      <Verdict tone={report.orphans.length === 0 ? "ok" : worst && worst.percent >= 50 ? "danger" : "warn"}>
        {report.orphans.length === 0
          ? `Every one of the ${report.total.toLocaleString()} pages in the sitemap has at least one inbound internal link.`
          : `${report.orphans.length.toLocaleString()} of ${report.total.toLocaleString()} sitemap pages have no inbound internal link. Google found them in the sitemap, saw nothing pointing at them and spent its crawl budget elsewhere.`}
        {worst
          ? ` The worst set is /${worst.set}/ at ${worst.percent}% (${worst.orphans.toLocaleString()} of ${worst.total.toLocaleString()}) — at that share it is one template that stopped emitting its links, not ${worst.orphans.toLocaleString()} separate mistakes.`
          : ""}
      </Verdict>
      <Ledger
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.set}
        getRowState={(row) => (row.percent >= 50 ? "danger" : row.percent >= 20 ? "attention" : "idle")}
        caption="Orphaned pages grouped by content set"
        empty={{
          title: "No orphans",
          detail: "Every sitemap URL is linked from somewhere else on the site.",
        }}
      />
      <p className="mt-2 text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-ink-3)" }}>
        Grouped by first path segment on purpose. A flat list of {report.orphans.length.toLocaleString()} paths
        is not a task; one set at a high percentage is.
      </p>
    </Section>
  );
}

function DeployGapBoard({ health }: { health: SeoHealth }) {
  if (health.gapUnavailable) {
    return (
      <Section label="Deploy gap — written here, not served there">
        <Panel>
          <p className="text-[length:var(--ac-text-sm)] leading-6" style={{ color: "var(--ac-ink-2)" }}>
            {health.gapUnavailable}
          </p>
        </Panel>
      </Section>
    );
  }

  const gap = health.gap;
  if (!gap) return null;

  type GapRow = { direction: "missing" | "stale"; set: string; count: number };
  const rows: GapRow[] = [
    ...health.gapMissingBySet.map((row) => ({ direction: "missing" as const, set: row.set, count: row.count })),
    ...health.gapStaleBySet.map((row) => ({ direction: "stale" as const, set: row.set, count: row.count })),
  ];

  const columns: LedgerColumn<GapRow>[] = [
    { key: "set", header: "Content set", width: "12rem", primary: true, cell: (row) => <Path value={`/${row.set}/`} /> },
    {
      key: "direction",
      header: "Direction",
      width: "16rem",
      cell: (row) => (
        <span style={{ color: "var(--ac-ink-2)" }}>
          {row.direction === "missing" ? "In the sitemap, not live" : "Live, not in the sitemap"}
        </span>
      ),
    },
    { key: "count", header: "Pages", width: "6rem", align: "right", cell: (row) => <span className="ac-num">{row.count.toLocaleString()}</span> },
  ];

  return (
    <Section label="Deploy gap — written here, not served there">
      <Verdict tone={health.gapSerious ? "danger" : gap.staleTotal > 0 ? "warn" : "ok"}>
        {gap.verdict} Agreement {gap.agreement}% across {gap.expected.toLocaleString()} expected pages.
      </Verdict>
      <Ledger
        columns={columns}
        rows={rows}
        getRowKey={(row) => `${row.direction}:${row.set}`}
        getRowState={(row) => (row.direction === "missing" ? "danger" : "attention")}
        caption="Deploy gap by content set, in both directions"
        empty={{
          title: "The live site serves exactly what this checkout publishes",
          detail: "Nothing is written-and-undeployed, and nothing is served that the sitemap has dropped.",
        }}
      />
      <p className="mt-2 text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-ink-3)" }}>
        Both directions matter. &ldquo;Missing&rdquo; is the blog rewrite that sat undeployed for 27 days
        with 2,735 links pointing at pages the server had never heard of. &ldquo;Stale&rdquo; is a section
        deleted from source and still being served, which no local check can see. The per-set counts
        above are built from every path in the gap, not a sample:{" "}
        {gap.missingTotal.toLocaleString()} missing and {gap.staleTotal.toLocaleString()} stale, all
        grouped.
      </p>
    </Section>
  );
}

function RedirectBoard({ health }: { health: SeoHealth }) {
  const report = health.redirects;
  type ChainRow = (typeof report.chains)[number];

  const columns: LedgerColumn<ChainRow>[] = [
    {
      key: "kind",
      header: "Kind",
      width: "6rem",
      primary: true,
      cell: (row) => <StatusDot tone={row.kind === "loop" ? "danger" : "warn"} label={row.kind === "loop" ? "Loop" : "Chain"} />,
    },
    { key: "start", header: "First URL", width: "18rem", cell: (row) => <Path value={row.start} /> },
    {
      key: "walk",
      header: "Walk",
      width: "26rem",
      cell: (row) => (
        <span className="ac-num" style={{ overflowWrap: "anywhere", color: "var(--ac-ink-2)" }}>
          {row.hops.join(" → ")}
          {row.kind === "loop" ? " …" : ""}
        </span>
      ),
    },
    { key: "length", header: "Hops", width: "5rem", align: "right", cell: (row) => <span className="ac-num">{row.length}</span> },
    { key: "origins", header: "Declared in", width: "9rem", hideOnMobile: true, cell: (row) => <span style={{ color: "var(--ac-ink-3)" }}>{row.origins.join(", ")}</span> },
  ];

  return (
    <Section label="Redirect chains and loops">
      <Verdict tone={report.loops > 0 ? "danger" : report.total > 0 ? "warn" : "ok"}>{report.verdict}</Verdict>
      {health.redirectsError && (
        <Panel className="mb-3">
          <p className="text-[length:var(--ac-text-sm)] leading-6" style={{ color: "var(--ac-ink-2)" }}>
            {health.redirectsError}
          </p>
        </Panel>
      )}
      <Ledger
        columns={columns}
        rows={report.chains}
        getRowKey={(row) => `${row.kind}:${row.start}`}
        getRowState={(row) => (row.kind === "loop" ? "danger" : "attention")}
        caption="Redirects that take more than one hop, or never terminate"
        empty={{
          title: `All ${report.rules.toLocaleString()} exact-path redirects land in one hop`,
          detail: "No chains, no loops. Each source points straight at a URL that answers.",
        }}
      />
      <Capped shown={report.shown} total={report.total} noun="chains and loops" />
      {report.conflictingSources.length > 0 && (
        <p className="mt-2 text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-ink-3)" }}>
          {report.conflictingSources.length} source(s) are declared twice with different destinations, so
          which rule wins depends on table order: {report.conflictingSources.slice(0, 5).map((row) => row.source).join(", ")}
          {report.conflictingSources.length > 5 ? ", …" : ""}
        </p>
      )}
      <p className="mt-2 text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-ink-3)" }}>
        Walked: the legacy 301 table in code and the active database redirect rules.
        {report.skippedPatterns.length > 0
          ? ` ${report.skippedPatterns.length} pattern rule(s) were skipped — a rule with a :param or a * cannot be resolved without the request it would match, so it is named rather than guessed at.`
          : ""}
      </p>
    </Section>
  );
}

function CanonicalBoard({ health }: { health: SeoHealth }) {
  const report = health.canonical;
  if (!report) return null;
  type ConflictRow = (typeof report.conflicts)[number];

  const LABEL: Record<ConflictRow["kind"], string> = {
    "off-site": "Points off-site",
    "to-missing": "Points at a 404",
    "to-redirect": "Points at a redirect",
    shared: "Claimed by several pages",
  };

  const columns: LedgerColumn<ConflictRow>[] = [
    {
      key: "kind",
      header: "Problem",
      width: "12rem",
      primary: true,
      cell: (row) => <StatusDot tone={row.kind === "shared" ? "warn" : "danger"} label={LABEL[row.kind]} />,
    },
    { key: "canonical", header: "Canonical", width: "20rem", cell: (row) => <Path value={row.canonical} /> },
    {
      key: "pages",
      header: "Claimed by",
      width: "20rem",
      cell: (row) => (
        <span className="ac-num" style={{ overflowWrap: "anywhere", color: "var(--ac-ink-2)" }}>
          {row.pages.slice(0, 3).join(", ")}
          {row.pages.length > 3 ? ` +${row.pages.length - 3} more` : ""}
        </span>
      ),
    },
    { key: "detail", header: "Why it matters", width: "24rem", hideOnMobile: true, cell: (row) => <span style={{ color: "var(--ac-ink-3)" }}>{row.detail}</span> },
  ];

  return (
    <Section label="Canonical conflicts">
      <Verdict tone={report.byKind["off-site"] + report.byKind["to-missing"] + report.byKind["to-redirect"] > 0 ? "danger" : report.total > 0 ? "warn" : "ok"}>
        {report.verdict}
        {report.withoutCanonical > 0 ? ` ${report.withoutCanonical.toLocaleString()} crawled pages carry no canonical at all — a separate defect, counted but not listed here.` : ""}
      </Verdict>
      <Ledger
        columns={columns}
        rows={report.conflicts}
        // The page is in the key as well as the canonical: the per-page kinds
        // emit one row each, and two pages naming the same bad canonical would
        // otherwise collide on a React key.
        getRowKey={(row) => `${row.kind}:${row.canonical}:${row.pages[0] ?? ""}`}
        getRowState={(row) => (row.kind === "shared" ? "attention" : "danger")}
        caption="Canonical tags pointing somewhere they should not"
        empty={{
          title: "Every canonical points at a live URL on this site",
          detail: `All ${report.claims.toLocaleString()} crawled pages name a canonical that answers 200 and is not itself a redirect.`,
        }}
      />
      <Capped shown={report.shown} total={report.total} noun="conflicts" />
    </Section>
  );
}

function DuplicateBoard({ health }: { health: SeoHealth }) {
  const report = health.duplicates;
  if (!report) return null;
  type DupeRow = (typeof report.groups)[number];

  const FIELD: Record<DupeRow["field"], string> = {
    title: "Title",
    description: "Meta description",
    h1: "H1",
  };

  const columns: LedgerColumn<DupeRow>[] = [
    { key: "field", header: "Field", width: "9rem", primary: true, cell: (row) => <span style={{ color: "var(--ac-ink)" }}>{FIELD[row.field]}</span> },
    { key: "count", header: "Pages", width: "6rem", align: "right", cell: (row) => <span className="ac-num" style={{ fontWeight: 600 }}>{row.count.toLocaleString()}</span> },
    {
      key: "value",
      header: "Shared value",
      width: "26rem",
      cell: (row) => (
        <span style={{ overflowWrap: "anywhere", color: "var(--ac-ink-2)" }}>{row.value}</span>
      ),
    },
    {
      key: "sets",
      header: "Sets",
      width: "10rem",
      hideOnMobile: true,
      cell: (row) => <span className="ac-num" style={{ color: "var(--ac-ink-3)" }}>{row.sets.map((set) => `/${set}/`).join(" ")}</span>,
    },
    {
      key: "paths",
      header: "Examples",
      width: "22rem",
      hideOnMobile: true,
      cell: (row) => (
        <span className="ac-num" style={{ overflowWrap: "anywhere", color: "var(--ac-ink-3)" }}>
          {row.paths.join(", ")}
          {row.pathsCapped ? ` +${row.count - row.paths.length} more` : ""}
        </span>
      ),
    },
  ];

  return (
    <Section label="Duplicate titles, descriptions and H1s">
      <Verdict tone={report.total === 0 ? "ok" : report.affectedPages > report.pages / 4 ? "danger" : "warn"}>
        {report.verdict}
      </Verdict>
      <Ledger
        columns={columns}
        rows={report.groups}
        getRowKey={(row) => `${row.field}:${row.value}`}
        getRowState={(row) => (row.count >= 10 ? "danger" : "attention")}
        caption="Values shared by more than one page"
        empty={{
          title: "No two pages share a title, description or H1",
          detail: `All ${report.pages.toLocaleString()} crawled pages are distinct on all three fields.`,
        }}
      />
      <Capped shown={report.shown} total={report.total} noun="duplicate groups" />
      <p className="mt-2 text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-ink-3)" }}>
        Compared after collapsing case, whitespace and a trailing separator, because those are the
        same string to a reader and to Google. Blank values are counted as missing
        ({report.blankByField.title.toLocaleString()} titles, {report.blankByField.description.toLocaleString()} descriptions,
        {" "}{report.blankByField.h1.toLocaleString()} H1s), never grouped as duplicates.
      </p>
    </Section>
  );
}

function SchemaBoard({ health }: { health: SeoHealth }) {
  const report = health.schema;
  if (!report) return null;
  type SchemaRow = (typeof report.missingBySet)[number];

  const columns: LedgerColumn<SchemaRow>[] = [
    { key: "set", header: "Content set", width: "12rem", primary: true, cell: (row) => <Path value={`/${row.set}/`} /> },
    { key: "without", header: "No markup", width: "8rem", align: "right", cell: (row) => <span className="ac-num">{row.without.toLocaleString()}</span> },
    { key: "total", header: "Pages", width: "6rem", align: "right", cell: (row) => <span className="ac-num">{row.total.toLocaleString()}</span> },
    { key: "percent", header: "Share", width: "7rem", align: "right", cell: (row) => <span className="ac-num">{row.percent}%</span> },
  ];

  return (
    <Section label="Structured data">
      <Verdict tone={report.invalid > 0 ? "danger" : report.without > 0 ? "warn" : "ok"}>{report.verdict}</Verdict>
      <Ledger
        columns={columns}
        rows={report.missingBySet}
        getRowKey={(row) => row.set}
        getRowState={(row) => (row.percent >= 50 ? "danger" : "attention")}
        caption="Pages with no structured data, by content set"
        empty={{
          title: "Every crawled page emits structured data",
          detail: report.byType.length
            ? `Types in use: ${report.byType.slice(0, 6).map((row) => `${row.type} (${row.pages.toLocaleString()})`).join(", ")}.`
            : undefined,
        }}
      />
      {report.byType.length > 0 && (
        <p className="mt-2 text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-ink-3)" }}>
          Types in use: {report.byType.slice(0, 8).map((row) => `${row.type} (${row.pages.toLocaleString()})`).join(", ")}
          {report.byType.length > 8 ? ", …" : ""}. This board checks that markup is present and parses,
          not that every property is correct — the two failures that cost rich results here are an
          absent block and one Google cannot read.
        </p>
      )}
    </Section>
  );
}

export default async function AdminSeoHealthPage() {
  // Ungated, this hands any signed-in staff member the full defect list for
  // every URL on the site, including the ones that are not supposed to be live.
  await requireCapability("seo.manage");
  const health = await loadSeoHealth();

  const metrics = [
    { label: "Redirect loops", value: health.redirects.loops },
    { label: "Redirect chains", value: health.redirects.total - health.redirects.loops },
    { label: "Orphan pages", value: health.orphans ? health.orphans.orphans.length.toLocaleString() : "—" },
    { label: "Not deployed", value: health.gap ? health.gap.missingTotal.toLocaleString() : "—" },
    { label: "Served, unlisted", value: health.gap ? health.gap.staleTotal.toLocaleString() : "—" },
    { label: "Canonical conflicts", value: health.canonical ? health.canonical.total.toLocaleString() : "—" },
    { label: "Duplicate groups", value: health.duplicates ? health.duplicates.total.toLocaleString() : "—" },
    { label: "No structured data", value: health.schema ? health.schema.without.toLocaleString() : "—" },
  ];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="SEO"
        title="SEO health"
        description="The internal-link graph, the deploy gap in both directions, redirect chains and loops, canonical conflicts, duplicate metadata and structured-data coverage."
      />
      <Freshness health={health} />
      <MetricRail metrics={metrics} />
      {health.artefact.state === "ok" ? (
        <>
          <OrphanBoard health={health} />
          <DeployGapBoard health={health} />
        </>
      ) : (
        <NoArtefact health={health} />
      )}
      <RedirectBoard health={health} />
      {health.artefact.state === "ok" && (
        <>
          <CanonicalBoard health={health} />
          <DuplicateBoard health={health} />
          <SchemaBoard health={health} />
        </>
      )}
    </AdminShell>
  );
}
