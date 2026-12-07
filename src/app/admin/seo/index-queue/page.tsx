import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { loadQueue } from "../../_lib/gsc-admin";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { Panel } from "../../_ui/page-shell";
import { Timestamp } from "../../_ui/marks";
import { toSitePath } from "@/lib/gsc/credentials";

import {
  ActionResult,
  CapNote,
  GscTabs,
  QuotaMeter,
  SubmitButton,
  TextField,
  num,
  resultFrom,
} from "../performance/gsc-ui";
import { enqueueUrlsAction, inspectQueuedAction } from "./actions";

/**
 * The index-request queue.
 *
 * ## What this honestly is
 *
 * There is no public API that requests indexing for an ordinary page. The
 * Indexing API covers JobPosting and BroadcastEvent only, this site ships no
 * JobPosting schema on purpose, and using it anyway would be both ineffective
 * and against its terms. The real "Request indexing" button is in the Search
 * Console UI and is a manual click — the same shape as the "Validate fix"
 * button, which is also UI-only.
 *
 * So the queue records the DECISION — which URLs somebody wants looked at and
 * why — runs the one call that is available (URL Inspection, 2,000 a day),
 * and links out for the click. Naming it something that implied it submits to
 * Google would have been the more flattering lie, and whoever inherited it
 * would have spent a week wondering why nothing got indexed.
 */

export const dynamic = "force-dynamic";

export const metadata = { title: "Index queue — IBGram admin" };

const STATUS_TONE: Record<string, string> = {
  queued: "var(--ac-info)",
  inspected: "var(--ac-ok)",
  failed: "var(--ac-danger)",
};

export default async function GscIndexQueuePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("seo.manage");

  const board = await loadQueue();
  const result = resultFrom(await searchParams);

  if (!board.ready) {
    return (
      <AdminShell>
        <AdminPageHeader eyebrow="Search Console" title="Index queue" />
        <GscTabs current="/admin/seo/index-queue" />
        <AdminEmptyState title="The index-queue migration has not run" detail={board.notice} />
      </AdminShell>
    );
  }

  const columns: Array<LedgerColumn<(typeof board.rows)[number]>> = [
    {
      key: "url",
      header: "URL",
      width: "22rem",
      primary: true,
      cell: (row) => (
        <div className="min-w-0">
          <span className="break-words">{toSitePath(row.url)}</span>
          {row.note && (
            <p className="mt-0.5 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              {row.note}
            </p>
          )}
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "7rem",
      cell: (row) => (
        <span className="font-semibold" style={{ color: STATUS_TONE[row.status] ?? "var(--ac-ink-3)" }}>
          {row.status}
        </span>
      ),
    },
    {
      key: "coverageState",
      header: "Google says",
      width: "14rem",
      cell: (row) => <span className="break-words">{row.coverageState ?? "—"}</span>,
    },
    {
      key: "lastCrawlTime",
      header: "Google last looked",
      width: "10rem",
      align: "right",
      cell: (row) => <Timestamp value={row.lastCrawlTime} />,
    },
    {
      key: "createdAt",
      header: "Queued",
      width: "9rem",
      align: "right",
      hideOnMobile: true,
      cell: (row) => <Timestamp value={row.createdAt} />,
    },
    {
      key: "detail",
      header: "Detail",
      width: "14rem",
      hideOnMobile: true,
      cell: (row) => (
        <span className="break-words" style={{ color: "var(--ac-ink-3)" }}>
          {row.detail ?? "—"}
        </span>
      ),
    },
  ];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Search Console"
        title="Index queue"
        description="URLs somebody has asked to be looked at. Inspecting one records what Google currently thinks of it; asking Google to index it is still a manual click in Search Console, because no API offers it for ordinary pages."
      />
      <GscTabs current="/admin/seo/index-queue" />

      <ActionResult message={result.message} tone={result.tone} />
      <QuotaMeter quota={board.quota} />

      <div className="mb-5 grid gap-3 lg:grid-cols-2">
        <Panel>
          <form action={enqueueUrlsAction} className="flex flex-col gap-3">
            <label className="block">
              <span className="ac-section mb-1 block">URLs, one per line</span>
              <textarea
                name="urls"
                rows={4}
                required
                placeholder={"/gurgaon/ib-maths-tutor/\nhttps://www.ibgram.com/uae/"}
                className="w-full rounded-[var(--ac-radius-sm)] border px-2.5 py-1.5 text-[length:var(--ac-text-sm)]"
                style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
              />
            </label>
            <div className="flex flex-wrap items-end gap-2">
              <TextField name="note" label="Why (optional)" placeholder="Rewrote the title on 14 Nov" />
              <SubmitButton>Add to queue</SubmitButton>
            </div>
            <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              A path or a full URL. Up to 500 at a time. Adding to the queue spends no quota.
            </p>
          </form>
        </Panel>

        <Panel>
          <form action={inspectQueuedAction} className="flex flex-col gap-3">
            <div className="flex flex-wrap items-end gap-2">
              <TextField name="count" label="Inspect this many waiting" type="number" defaultValue="10" />
              <SubmitButton>Inspect</SubmitButton>
            </div>
            <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              {board.waiting
                ? `${num(board.waiting)} waiting. `
                : "Nothing is waiting. "}
              Each inspection is one call against today&apos;s {num(board.quota.limit)} and takes about a
              second, so batches are capped at 25.
            </p>
            <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              To actually request indexing, open{" "}
              <a
                href={board.consoleUrl}
                target="_blank"
                rel="noreferrer"
                style={{ color: "var(--ac-navy-500)", textDecoration: "underline" }}
              >
                Search Console
              </a>
              , paste the URL into the inspection bar and press Request indexing. That click has no API.
            </p>
          </form>
        </Panel>
      </div>

      <CapNote shown={board.rows.length} total={board.total} what="URLs" />

      <Ledger
        caption="URLs in the index-request queue"
        columns={columns}
        rows={board.rows}
        getRowKey={(row) => row.id}
        empty={{
          title: "The queue is empty",
          detail:
            "Nothing has been queued yet. Paste the URLs you have just changed into the box above — the CTR and movement boards are the usual source of them.",
        }}
      />
    </AdminShell>
  );
}
