import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { loadCoverage } from "../../_lib/gsc-admin";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { Panel } from "../../_ui/page-shell";
import { Timestamp } from "../../_ui/marks";
import { toSitePath } from "@/lib/gsc/credentials";

import {
  ActionResult,
  GscEmpty,
  GscNotice,
  GscTabs,
  QuotaMeter,
  SubmitButton,
  TextField,
  num,
  resultFrom,
} from "../performance/gsc-ui";
import { sampleCoverageAction } from "../index-queue/actions";

/**
 * Coverage by state, from real URL Inspection verdicts.
 *
 * `scripts/gsc/coverage-sample.mjs` in the panel, with one structural change:
 * the script inspected a fresh sample every run, which is fine from a
 * terminal and wrong on a page — a render that spends quota burns the day's
 * 2,000 in a handful of refreshes and then shows nothing.
 *
 * So this board READS the inspections already recorded and spends quota only
 * when somebody presses the button. The figures are therefore a sample, they
 * say so, and the sample grows when you ask it to.
 *
 * `lastCrawlTime` is on every row for the reason the script's own header
 * gives: Google reports the state from its LAST crawl. A URL can sit in
 * "Excluded by noindex" for months after the page started serving
 * `index, follow`. Always read the crawl date against the deploy that fixed
 * the page before believing a bucket.
 */

export const dynamic = "force-dynamic";

export const metadata = { title: "Index coverage — IBGram admin" };

export default async function GscCoveragePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("seo.manage");

  const board = await loadCoverage();
  const result = resultFrom(await searchParams);

  if (!board.ready) {
    return (
      <AdminShell>
        <AdminPageHeader eyebrow="Search Console" title="Index coverage" />
        <GscTabs current="/admin/seo/coverage" />
        <AdminEmptyState title="The index-queue migration has not run" detail={board.notice} />
      </AdminShell>
    );
  }

  const columns: Array<LedgerColumn<(typeof board.states)[number]>> = [
    {
      key: "state",
      header: "Google's verdict",
      width: "18rem",
      primary: true,
      cell: (row) => (
        <div className="min-w-0">
          <span className="break-words font-medium">{row.state}</span>
          <p className="mt-0.5 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            {row.samples.map((sample) => toSitePath(sample.url)).slice(0, 2).join(" · ")}
          </p>
        </div>
      ),
    },
    { key: "count", header: "URLs", width: "5.5rem", align: "right", cell: (row) => <span className="ac-num">{num(row.count)}</span> },
    {
      key: "share",
      header: "Share",
      width: "5.5rem",
      align: "right",
      cell: (row) => (
        <span className="ac-num">
          {board.inspected ? `${Math.round((row.count / board.inspected) * 100)}%` : "—"}
        </span>
      ),
    },
    {
      key: "oldestCrawl",
      header: "Oldest crawl",
      width: "10rem",
      align: "right",
      cell: (row) => <Timestamp value={row.oldestCrawl} />,
    },
    {
      key: "newestCrawl",
      header: "Newest crawl",
      width: "10rem",
      align: "right",
      hideOnMobile: true,
      cell: (row) => <Timestamp value={row.newestCrawl} />,
    },
  ];

  const share = board.sitemapSize ? (board.inspected / board.sitemapSize) * 100 : null;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Search Console"
        title="Index coverage"
        description="What Google said about each URL the last time it looked. Every verdict here is as old as its crawl date — a page can sit in an excluded bucket for months after the fix shipped, so read the crawl date before trusting the state."
      />
      <GscTabs current="/admin/seo/coverage" />

      <ActionResult message={result.message} tone={result.tone} />
      {board.sitemapFailure && (
        <GscNotice
          failure={{
            reason: board.sitemapFailure.reason,
            message: `${board.sitemapFailure.message} The verdicts below are unaffected; what is missing is the sitemap total they are a sample of.`,
          }}
          what="The live sitemap"
        />
      )}
      <QuotaMeter quota={board.quota} />

      <Panel className="mb-5">
        <form action={sampleCoverageAction} className="flex flex-wrap items-end gap-2">
          <TextField name="count" label="Inspect this many more sitemap URLs" type="number" defaultValue="10" />
          <SubmitButton>Sample</SubmitButton>
        </form>
        <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          URLs are taken at an even stride through the sitemap rather than from the top, because the
          sitemap is grouped by section and the first ten would all be the same kind of page. Anything
          already inspected is skipped. Batches are capped at 25 — each one is a serial round-trip.
        </p>
      </Panel>

      {board.inspected === 0 ? (
        <GscEmpty
          title="Nothing has been inspected yet"
          detail={
            board.sitemapSize
              ? `The sitemap publishes ${num(board.sitemapSize)} URLs and none of them has been checked against Google from here. Press Sample above to spend a few of today's ${num(board.quota.limit)} inspections and start the picture.`
              : "No inspections are recorded and the live sitemap could not be read, so there is nothing to sample from yet. Fix the sitemap read first."
          }
        />
      ) : (
        <>
          <p className="mb-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
            {num(board.inspected)} URLs inspected
            {board.sitemapSize
              ? ` of ${num(board.sitemapSize)} in the sitemap — ${share!.toFixed(1)}%. These percentages describe the sample, not the site.`
              : "."}
          </p>
          <Ledger
            caption="Index coverage by state"
            columns={columns}
            rows={board.states}
            getRowKey={(row) => row.state}
          />
        </>
      )}
    </AdminShell>
  );
}
