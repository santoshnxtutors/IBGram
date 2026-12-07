import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { latestInspection, loadQuota, normaliseUrl } from "../../_lib/gsc-admin";
import { Panel } from "../../_ui/page-shell";
import { Timestamp } from "../../_ui/marks";
import { toSitePath } from "@/lib/gsc/credentials";

import {
  ActionResult,
  GscEmpty,
  GscTabs,
  QuotaMeter,
  SubmitButton,
  TextField,
  resultFrom,
} from "../performance/gsc-ui";
import { inspectOneAction } from "../index-queue/actions";

/**
 * One URL, inspected on demand.
 *
 * The page NEVER calls Google. The form's action does, writes the result to
 * `GscIndexRequest`, and sends the URL back in the query string; this renders
 * the stored row. Two reasons it is built that way rather than inspecting on
 * render:
 *
 *   1. A render that spends quota means a refresh spends quota, and the daily
 *      2,000 would go in an afternoon of F5.
 *   2. The stored row is the audit trail. "Who checked this URL and what did
 *      Google say at the time" is the question that gets asked three weeks
 *      later, and a figure that only ever existed on a screen cannot answer
 *      it.
 */

export const dynamic = "force-dynamic";

export const metadata = { title: "Inspect a URL — IBGram admin" };

function Field({ label, value, hint }: { label: string; value: string | null; hint?: string }) {
  return (
    <div className="border-t py-2 first:border-t-0" style={{ borderColor: "var(--ac-line)" }}>
      <p className="ac-section">{label}</p>
      <p className="mt-0.5 break-words text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink)" }}>
        {value ?? "—"}
      </p>
      {hint && (
        <p className="mt-0.5 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          {hint}
        </p>
      )}
    </div>
  );
}

export default async function GscInspectPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("seo.manage");

  const query = await searchParams;
  const result = resultFrom(query);
  const raw = Array.isArray(query.url) ? query.url[0] : query.url;
  const url = raw ? normaliseUrl(raw) : null;

  const [quota, row] = await Promise.all([loadQuota(), url ? latestInspection(url) : Promise.resolve(null)]);

  const canonicalMismatch =
    row && row !== "migration-missing" && row.googleCanonical && row.googleCanonical !== row.url;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Search Console"
        title="Inspect a URL"
        description="Ask Google what it currently knows about one page. Everything it answers is the state at its last crawl, not right now."
      />
      <GscTabs current="/admin/seo/inspect" />

      <ActionResult message={result.message} tone={result.tone} />
      {quota.ready ? (
        <QuotaMeter quota={quota.quota} resetsAt={quota.resetsAt} />
      ) : (
        <AdminEmptyState title="The index-queue migration has not run" detail={quota.notice} />
      )}

      <Panel className="mb-5">
        <form action={inspectOneAction} className="flex flex-wrap items-end gap-2">
          <TextField
            name="url"
            label="URL or path"
            placeholder="/gurgaon/ib-maths-tutor/"
            defaultValue={raw ?? ""}
            required
          />
          <SubmitButton>Inspect</SubmitButton>
        </form>
        <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          One call against today&apos;s budget. The result is stored, so coming back to this page costs
          nothing.
        </p>
      </Panel>

      {!url && (
        <GscEmpty
          title="Nothing inspected yet"
          detail="Paste a path or a full URL above. A path is resolved against the public site, so /uae/ and https://www.ibgram.com/uae/ are the same request."
        />
      )}

      {url && row === "migration-missing" && (
        <AdminEmptyState
          title="The index-queue migration has not run"
          detail="Inspections are stored in GscIndexRequest, which does not exist yet. Apply database/migrations/phase9/001-gsc-index-queue.sql."
        />
      )}

      {url && row === null && (
        <GscEmpty
          title={`Nothing stored for ${toSitePath(url)}`}
          detail="This URL has never been inspected from the console. Press Inspect to spend one call and record what Google says."
        />
      )}

      {url && row && row !== "migration-missing" && (
        <Panel>
          <h2 className="mb-1 text-[length:var(--ac-text-lg)] font-semibold" style={{ color: "var(--ac-ink)" }}>
            {toSitePath(row.url)}
          </h2>
          <p className="mb-3 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            Recorded <Timestamp value={row.inspectedAt} />
          </p>

          <Field
            label="Coverage"
            value={row.coverageState}
            hint="Google's own wording for why this URL is or is not in the index."
          />
          <Field label="Verdict" value={row.verdict} />
          <Field
            label="Google last crawled it"
            value={row.lastCrawlTime ? row.lastCrawlTime.toISOString() : "Never"}
            hint="Everything above describes that moment. If this predates the deploy that fixed the page, the verdict is stale rather than wrong."
          />
          <Field label="Indexing state" value={row.indexingState} />
          <Field label="robots.txt" value={row.robotsState} />
          <Field
            label="Canonical Google chose"
            value={row.googleCanonical}
            hint={
              canonicalMismatch
                ? "This is not the URL that was inspected. Google is folding this page into another one, which is why it earns no impressions of its own."
                : undefined
            }
          />
          {row.detail && <Field label="What went wrong" value={row.detail} />}
        </Panel>
      )}
    </AdminShell>
  );
}
