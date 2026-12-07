import Link from "next/link";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import {
  GENERATOR_MAX_ITEMS,
  OPENING_THRESHOLD,
  SIMILARITY_THRESHOLD,
  getGeneratorJob,
  listGeneratorJobs,
  type GeneratorItem,
  type GeneratorJob,
} from "../_lib/generator-queue";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { StatusDot, Timestamp, type DotTone } from "../_ui/marks";
import { MetricRail, Panel, Section } from "../_ui/page-shell";
import { NewRunForm, RunControls } from "./QueueRunner";

export const dynamic = "force-dynamic";
export const metadata = { title: "Generator runs | IB Gram Admin" };

/**
 * The page generator's run history.
 *
 * The generator wizard makes one page at a time and forgets it. This is the
 * other half: a run is a row, every page in it is a row, and the similarity
 * gate's verdict is written next to the page it held back — so "we generated
 * forty area pages last Tuesday and nine of them were the same page" is a
 * question somebody can answer.
 *
 * Gated on `seo.manage`, matching the wizard it wraps: these runs write
 * landing-page drafts for the live site.
 */

const JOB_LIMIT = 20;

const LEVEL_TONE: Record<string, DotTone> = {
  queued: "idle",
  running: "info",
  info: "ok",
  warn: "warn",
  error: "danger",
};

const LEVEL_LABEL: Record<string, string> = {
  queued: "Queued",
  running: "Running",
  info: "Generated",
  warn: "Held back",
  error: "Failed",
};

const JOB_COLUMNS: Array<LedgerColumn<GeneratorJob>> = [
  {
    key: "started",
    header: "Run",
    width: "13rem",
    primary: true,
    cell: (row) => <Timestamp value={row.createdAt} />,
  },
  { key: "status", header: "Status", width: "8rem", cell: (row) => row.status },
  {
    key: "progress",
    header: "Progress",
    width: "9rem",
    align: "right",
    cell: (row) => `${row.done} / ${row.total}`,
  },
  { key: "ok", header: "Generated", width: "8rem", align: "right", cell: (row) => row.ok },
  { key: "gated", header: "Held back", width: "8rem", align: "right", cell: (row) => row.gated },
  { key: "failed", header: "Failed", width: "7rem", align: "right", cell: (row) => row.failed },
  {
    key: "by",
    header: "Started by",
    width: "9rem",
    hideOnMobile: true,
    cell: (row) => row.requestedBy ?? "—",
  },
];

const ITEM_COLUMNS: Array<LedgerColumn<GeneratorItem>> = [
  {
    key: "place",
    header: "Page",
    width: "16rem",
    primary: true,
    cell: (row) => row.spec?.localityName || row.spec?.cityName || row.slug || "—",
  },
  {
    key: "level",
    header: "Outcome",
    width: "9rem",
    cell: (row) => (
      <StatusDot tone={LEVEL_TONE[row.level] ?? "idle"} label={LEVEL_LABEL[row.level] ?? row.level} />
    ),
  },
  { key: "message", header: "What happened", width: "26rem", cell: (row) => row.message },
  {
    key: "score",
    header: "Closest match",
    width: "14rem",
    // The score alone is a number nobody can act on. Naming the page it
    // matched is what turns "47%" into "rewrite this against that one".
    cell: (row) =>
      row.score === null ? "—" : `${Math.round(row.score * 100)}% · ${row.against ?? "nothing"}`,
  },
  {
    key: "at",
    header: "Finished",
    width: "11rem",
    hideOnMobile: true,
    cell: (row) => <Timestamp value={row.createdAt} />,
  },
];

export default async function GeneratorJobsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("seo.manage");

  const params = await searchParams;
  const raw = params.job;
  const jobId = (Array.isArray(raw) ? raw[0] : raw)?.trim() || null;

  const [list, detail] = await Promise.all([
    listGeneratorJobs(JOB_LIMIT),
    jobId ? getGeneratorJob(jobId) : Promise.resolve({ job: null, error: null }),
  ]);

  const job = detail.job;
  const queued = job ? job.total - job.done : 0;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Growth"
        title="Generator runs"
        description="Batch page generation, one row per page, with the similarity gate's verdict beside each one. Drafts are generated here; publishing them is still a separate, deliberate step."
      />

      {list.error ? (
        <AdminEmptyState title="Generator runs unavailable" detail={list.error} />
      ) : (
        <>
          {job ? (
            <>
              <MetricRail
                metrics={[
                  { label: "Pages", value: job.total },
                  { label: "Generated", value: job.ok },
                  { label: "Held back", value: job.gated },
                  { label: "Failed", value: job.failed },
                ]}
              />

              <Section
                label="This run"
                actions={
                  <Link
                    href="/admin/generator-jobs"
                    className="font-semibold underline"
                    style={{ color: "var(--ac-navy-700)", fontSize: "var(--ac-text-xs)" }}
                  >
                    All runs
                  </Link>
                }
              >
                <Panel>
                  <RunControls jobId={job.id} queued={queued} total={job.total} done={job.done} />
                  <p className="mt-3" style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-xs)" }}>
                    One page per request, so closing this tab loses the page in flight and nothing else.
                    The gate holds a page back when it shares {Math.round(SIMILARITY_THRESHOLD * 100)}% or
                    more of its four-word phrases with another page in this run, or{" "}
                    {Math.round(OPENING_THRESHOLD * 100)}% of its opening with a page that already exists.
                    Held-back pages are kept, not discarded — rewrite them and run again.
                  </p>
                </Panel>
              </Section>

              <Section label="Pages in this run">
                <Ledger
                  caption="Every page this run attempted, in order"
                  columns={ITEM_COLUMNS}
                  rows={job.items}
                  getRowKey={(row) => row.id}
                  getRowState={(row) =>
                    row.level === "error" ? "danger" : row.level === "warn" ? "attention" : row.level === "info" ? "done" : "idle"
                  }
                  empty={{
                    title: "This run has no pages",
                    detail: "Nothing was queued, which should not happen — the run was created empty.",
                  }}
                />
              </Section>
            </>
          ) : (
            <>
              <Section label="Start a run">
                <Panel>
                  <NewRunForm />
                  <p className="mt-3" style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-xs)" }}>
                    Up to {GENERATOR_MAX_ITEMS} pages per run. Each one is generated, checked against the
                    others in the run and against the pages that already exist, and logged — then you press
                    Run and watch it go.
                  </p>
                </Panel>
              </Section>

              <Section label={`Recent runs`}>
                {list.jobs.length === JOB_LIMIT && (
                  <Panel className="mb-2">
                    <p style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-sm)" }}>
                      The {JOB_LIMIT} most recent runs only. Older runs are still in the database and still
                      counted nowhere on this page.
                    </p>
                  </Panel>
                )}
                <Ledger
                  caption="Generator runs, newest first"
                  columns={JOB_COLUMNS}
                  rows={list.jobs}
                  getRowKey={(row) => row.id}
                  getRowHref={(row) => `/admin/generator-jobs?job=${row.id}`}
                  getRowState={(row) =>
                    row.failed > 0 ? "danger" : row.gated > 0 ? "attention" : row.status === "completed" ? "done" : "active"
                  }
                  empty={{
                    title: "No runs yet",
                    detail: "Queue one above. A run records every page it attempted, so a batch you regret is one you can read back.",
                  }}
                />
              </Section>
            </>
          )}

          {jobId && !job && !detail.error && (
            <AdminEmptyState
              title="No such run"
              detail="That run does not exist, or it was removed. The list of runs is above."
            />
          )}
          {detail.error && <AdminEmptyState title="This run could not be read" detail={detail.error} />}
        </>
      )}
    </AdminShell>
  );
}
