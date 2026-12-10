import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { loadSitemaps } from "../../_lib/gsc-admin";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { MetricRail } from "../../_ui/page-shell";
import { Timestamp } from "../../_ui/marks";

import { ActionResult, Freshness, GscNotice, GscTabs, SubmitButton, num, resultFrom } from "../performance/gsc-ui";
import { resubmitSitemapAction } from "./actions";

/**
 * Sitemap status and submission.
 *
 * `scripts/gsc/sitemap-lag.mjs` and `scripts/gsc/resubmit-sitemaps.mjs` on
 * one screen. The number the lag script exists to produce is the one in the
 * rail: the index's own "discovered pages" total against the sum of its
 * children. When those disagree, a stale child is responsible and the table
 * says which — "caching" is not an explanation.
 *
 * Submitting the index alone is not enough on this property: each child is
 * registered separately, and a child that is not re-submitted keeps its old
 * lastDownloaded. Hence "Re-submit all".
 */

export const dynamic = "force-dynamic";

export const metadata = { title: "Sitemaps — IBGram admin" };

export default async function GscSitemapsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("seo.manage");

  const board = await loadSitemaps();
  const result = resultFrom(await searchParams);

  const columns: Array<LedgerColumn<(typeof board.rows)[number]>> = [
    {
      key: "path",
      header: "Sitemap",
      width: "20rem",
      primary: true,
      cell: (row) => (
        <span className="break-words">
          {row.path.replace(/^https?:\/\/[^/]+\//, "")}
          {row.isSitemapsIndex && (
            <span className="ml-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              index
            </span>
          )}
        </span>
      ),
    },
    { key: "submitted", header: "Submitted", width: "7rem", align: "right", cell: (row) => <span className="ac-num">{num(row.submitted)}</span> },
    {
      key: "indexed",
      header: "Indexed",
      width: "7rem",
      align: "right",
      cell: (row) => (
        <span className="ac-num" style={{ color: "var(--ac-ink-3)" }}>
          {/* Google stopped populating this field years ago. Showing a bare
              0 reads as "none of these pages are indexed", which is false
              and alarming — so it says what it is. */}
          {row.indexed ? num(row.indexed) : "not reported"}
        </span>
      ),
    },
    {
      key: "errors",
      header: "Errors",
      width: "5.5rem",
      align: "right",
      cell: (row) => (
        <span className="ac-num" style={{ color: row.errors ? "var(--ac-danger)" : "var(--ac-ink-3)" }}>
          {num(row.errors)}
        </span>
      ),
    },
    {
      key: "warnings",
      header: "Warnings",
      width: "6rem",
      align: "right",
      hideOnMobile: true,
      cell: (row) => (
        <span className="ac-num" style={{ color: row.warnings ? "var(--ac-warn)" : "var(--ac-ink-3)" }}>
          {num(row.warnings)}
        </span>
      ),
    },
    {
      key: "lastDownloaded",
      header: "Google last read it",
      width: "10rem",
      align: "right",
      cell: (row) => <Timestamp value={row.lastDownloaded} />,
    },
    {
      key: "resubmit",
      header: "",
      width: "7rem",
      align: "right",
      cell: (row) => (
        <form action={resubmitSitemapAction}>
          <input type="hidden" name="feedpath" value={row.path} />
          <SubmitButton tone="quiet" pendingLabel="Sending…">Re-submit</SubmitButton>
        </form>
      ),
    },
  ];

  const drift = board.index ? board.index.submitted - board.childSubmitted : 0;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Search Console"
        title="Sitemaps"
        description="What Google has recorded for each sitemap, and the button that nudges it to look again. Re-submitting does not force a crawl; it moves the sitemap up Google's own queue."
        actions={
          board.rows.length ? (
            <form action={resubmitSitemapAction}>
              {board.rows.map((row) => (
                <input key={row.path} type="hidden" name="feedpath" value={row.path} />
              ))}
              <SubmitButton pendingLabel={`Re-submitting ${board.rows.length}…`}>Re-submit all {board.rows.length}</SubmitButton>
            </form>
          ) : undefined
        }
      />
      <GscTabs current="/admin/seo/sitemaps" />

      <ActionResult message={result.message} tone={result.tone} />
      {board.failure && <GscNotice failure={board.failure} what="The sitemap list" />}

      {!board.failure && (
        <>
          <Freshness fetchedAt={board.fetchedAt} cached={board.cached} />
          <MetricRail
            metrics={[
              { label: "Sitemaps registered", value: num(board.rows.length) },
              { label: "Index reports", value: board.index ? num(board.index.submitted) : "—" },
              { label: "Children add up to", value: num(board.childSubmitted) },
              { label: "Difference", value: num(drift) },
            ]}
          />
          {board.index && drift !== 0 && (
            <p className="mb-4 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              The index and its children disagree by {num(Math.abs(drift))} URLs. That gap belongs to a
              specific child, not to caching — compare each row&apos;s submitted count against what the
              child actually serves, and re-submit the one that is behind.
            </p>
          )}
        </>
      )}

      {/* The notice above already carries the sentence; a LedgerError under
          it would print the same thing in a second box. */}
      {!board.failure && (
      <Ledger
        caption="Sitemaps registered with Search Console"
        columns={columns}
        rows={board.rows}
        getRowKey={(row) => row.path}
        empty={{
          title: "Search Console has no sitemap for this property",
          detail:
            "The API answered and listed none. Submit https://www.ibgram.com/sitemap.xml from Search Console once, and every child registered under it will appear here.",
        }}
      />
      )}
    </AdminShell>
  );
}
