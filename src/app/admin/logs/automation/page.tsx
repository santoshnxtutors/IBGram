import Link from "next/link";

import { prisma } from "@/lib/db";
import { MAX_HOPS, type RunStatus } from "@/lib/automation/types";

import { AdminEmptyState } from "../../_components/AdminPrimitives";
import { can, isMissingTableError, requireCapability } from "../../_lib/access";
import { EXPORT_APPROVAL_THRESHOLD } from "../../_lib/audit";
import { logCursorToken, parseLogCursor } from "../../_lib/logs-admin";
import { redactMoney } from "../../_lib/money-fields";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { Ref, StatusDot, Timestamp, type DotTone, type SpineState } from "../../_ui/marks";
import { MetricRail, Panel } from "../../_ui/page-shell";
import { LogsExportButton } from "../LogsExportButton";
import { LogsFrame, withCursor } from "../_chrome";
import { exportAutomationRunsAction } from "./actions";
import { RUN_STATUSES, isRunStatus, runFilter } from "./runs";

export const dynamic = "force-dynamic";
export const metadata = { title: "Automation runs | IB Gram Admin" };

/**
 * Why a rule did what it did.
 *
 * This is the only surface in the console that can answer that question. The
 * engine's own comment makes the case: a rule that silently did nothing is the
 * hardest automation bug there is, because "it never fired", "it fired and the
 * conditions did not match" and "the kill switch ate it" look identical from
 * every other page and have three different fixes. `runRule` writes a row for
 * all three, and this page is where that row becomes readable.
 *
 * The step trace is therefore the point, not a detail view behind a click. A
 * dry-run step carries a `detail` saying what it WOULD have done, and that
 * sentence is the entire product of a rehearsal week — hiding it behind a
 * navigation would make the safety rail unusable exactly when it matters.
 */

/* -------------------------------------------------------------------------- */
/* What the statuses mean                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Six words that are not guessable from the word alone, so the page says them.
 *
 * "skipped" is the one that earns this glossary on its own: it is the most
 * common row in the table and it is not a failure, and an operator who reads
 * it as one goes looking for a broken rule that is working correctly.
 */
const STATUS_MEANING: Record<RunStatus, string> = {
  ok: "every action completed — or was recorded, in a dry run",
  skipped: "the conditions did not match. NOT a failure: the rule ran and decided to do nothing",
  failed: "an action threw. The sequence stopped there; later actions were not reached",
  ceiling: "the rule crossed its hourly budget and has been disabled",
  looped: `a chain hit the ${MAX_HOPS}-hop limit — an action re-triggered its own chain`,
  killed: "the global kill switch was on, so nothing ran",
};

const STATUS_TONE: Record<RunStatus, DotTone> = {
  ok: "ok",
  skipped: "idle",
  failed: "danger",
  ceiling: "danger",
  looped: "warn",
  killed: "info",
};

const STATUS_SPINE: Record<RunStatus, SpineState> = {
  ok: "done",
  skipped: "idle",
  failed: "danger",
  ceiling: "danger",
  looped: "attention",
  killed: "attention",
};

/* -------------------------------------------------------------------------- */
/* Rows                                                                       */
/* -------------------------------------------------------------------------- */

type Row = {
  id: string;
  status: string;
  steps: unknown;
  error: string | null;
  dryRun: boolean;
  hop: number;
  subjectType: string | null;
  subjectId: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  rule: { name: string };
};

/**
 * One step, as loosely as the database actually holds it.
 *
 * Deliberately NOT the engine's `RunStep`. `AutomationRun.steps` is a `Json`
 * column, so a row may have been written by an older build, hand-edited in
 * psql, or half-saved by a crashed request, and typing it as `RunStep` would
 * be an assertion about data nothing has checked. Every field is narrowed or
 * dropped, and a row that is not an array at all renders as an unreadable
 * trace rather than taking the page down with it — the worst possible failure
 * here is the log being unreachable on the day a rule misbehaves.
 */
type Step = {
  index: number | null;
  action: string;
  status: string;
  detail?: string;
  error?: string;
  ms?: number;
};

/** `null` for the whole value means unreadable; `null` for an entry means that one step is. */
function readSteps(value: unknown): Array<Step | null> | null {
  if (!Array.isArray(value)) return null;

  return value.map((entry) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return null;
    const step = entry as Record<string, unknown>;
    return {
      index: numberOrNull(step.index),
      action: typeof step.action === "string" && step.action ? step.action : "unnamed action",
      status: typeof step.status === "string" && step.status ? step.status : "unknown",
      detail: typeof step.detail === "string" ? step.detail : undefined,
      error: typeof step.error === "string" ? step.error : undefined,
      ms: numberOrNull(step.ms) ?? undefined,
    };
  });
}

/**
 * `Number(null)` is 0, not NaN, so a stored `null` would read as step 0 or 0ms.
 * An absent timing has to stay absent: "0ms" is a claim, "—" is the truth.
 */
function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

const STEP_TONE: Record<string, DotTone> = {
  done: "ok",
  would: "info",
  skipped: "idle",
  failed: "danger",
};

/**
 * Wall time across the run.
 *
 * Not a stopwatch, and the column is labelled "Took" rather than "Duration"
 * because of it: `startedAt` is the clock the engine PINS for a whole
 * dispatch, shared by every rule answering one event so they cannot disagree
 * about whether a lead is older than 120 minutes. The second rule in that loop
 * therefore shows the first rule's time inside its own. The per-action `ms`
 * figures in the trace are the real measurements; this is the outer bound.
 */
function took(row: Row): string {
  if (!row.finishedAt) return "—";
  const ms = row.finishedAt.getTime() - row.startedAt.getTime();
  // A negative span means the two clocks disagree, which is worth seeing as a
  // dash rather than being formatted into a confident "-3ms".
  if (!Number.isFinite(ms) || ms < 0) return "—";
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function Trace({ row }: { row: Row }) {
  const steps = readSteps(row.steps);

  if (steps === null) {
    return (
      <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-danger)" }}>
        Unreadable trace — this row&rsquo;s <code className="ac-data">steps</code> is not a step
        array. The run happened; its trace did not survive.
      </p>
    );
  }

  const failedAt = steps.findIndex((step) => step?.status === "failed");
  const summary = [
    steps.length === 0 ? "No steps" : steps.length === 1 ? "1 step" : `${steps.length} steps`,
    failedAt >= 0 ? `failed at step ${steps[failedAt]?.index ?? failedAt}` : null,
    row.dryRun && steps.length > 0 ? "rehearsed" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  /**
   * Open for the runs somebody came here to read.
   *
   * Anything that did not end `ok` needs explaining, and making the reader
   * click each one turns a triage pass into twenty clicks. `skipped` is the
   * exception even though it is not `ok`: its entire story is already in the
   * Outcome column, it has no steps and no error, so opening all of them would
   * print the same sentence two hundred times. An unrecognised status opens,
   * because nobody knows yet what it means.
   */
  const openByDefault = row.status !== "ok" && row.status !== "skipped";

  return (
    // The max width is what keeps the column stable: no column here declares a
    // width, so the browser sizes by content, and an unbounded trace would win
    // that auction and squeeze every other column to one word per line.
    <details open={openByDefault} className="max-w-[34rem] min-w-0">
      <summary className="cursor-pointer text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
        {summary}
      </summary>

      {row.error && (
        <p className="mt-1.5 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-danger)" }}>
          {row.error}
        </p>
      )}

      {steps.length === 0 ? (
        <p className="mt-1.5 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          {row.status === "skipped"
            ? "No steps: the conditions did not match, so no action was attempted."
            : "No steps: the run ended before any action was reached."}
        </p>
      ) : (
        <ol className="mt-1.5 flex flex-col gap-1.5">
          {steps.map((step, position) => (
            <li
              key={position}
              className="border-t pt-1.5 text-[length:var(--ac-text-xs)] first:border-t-0 first:pt-0"
              style={{ borderColor: "var(--ac-line)" }}
            >
              {step === null ? (
                <span style={{ color: "var(--ac-danger)" }}>
                  Step {position} is unreadable — not an object.
                </span>
              ) : (
                <>
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="ac-num font-semibold" style={{ color: "var(--ac-ink-3)" }}>
                      {step.index ?? position}
                    </span>
                    <code className="ac-data">{step.action}</code>
                    <StatusDot tone={STEP_TONE[step.status] ?? "idle"} label={step.status} />
                    {step.ms != null && (
                      <span className="ac-num tabular-nums" style={{ color: "var(--ac-ink-3)" }}>
                        {step.ms}ms
                      </span>
                    )}
                  </span>
                  {/* The whole value of a dry run is in `detail`: it is the
                      sentence describing the action that was not taken. */}
                  {step.detail && (
                    <span className="mt-0.5 block" style={{ color: "var(--ac-ink-2)" }}>
                      {step.detail}
                    </span>
                  )}
                  {step.error && (
                    <span className="mt-0.5 block" style={{ color: "var(--ac-danger)" }}>
                      {step.error}
                    </span>
                  )}
                </>
              )}
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}

/**
 * Columns. NONE declares a width, deliberately — a partial budget makes the
 * declared widths binding while the unsized ones collapse, which is how a
 * status pill ended up rendering one letter per line. Either all or none.
 */
const COLUMNS: Array<LedgerColumn<Row>> = [
  {
    key: "when",
    header: "When",
    primary: true,
    cell: (row) => <Timestamp value={row.startedAt} />,
  },
  { key: "rule", header: "Rule", cell: (row) => row.rule.name },
  {
    key: "subject",
    header: "Acted on",
    cell: (row) => {
      if (!row.subjectType && !row.subjectId) {
        // A schedule sweep that matched no row, or an event fired without a
        // subject. Blank would read as a broken join.
        return <span style={{ color: "var(--ac-ink-3)" }}>No subject</span>;
      }
      return (
        <>
          <p>{row.subjectType ?? "unknown type"}</p>
          {row.subjectId && <Ref value={row.subjectId} />}
        </>
      );
    },
  },
  {
    key: "status",
    header: "Outcome",
    cell: (row) =>
      isRunStatus(row.status) ? (
        <StatusDot tone={STATUS_TONE[row.status]} label={row.status} />
      ) : (
        // `status` is a free string column, so a value outside the union is
        // possible. Printed verbatim: inventing a tone for it would hide that
        // something wrote a status the engine does not define.
        <StatusDot tone="idle" label={row.status || "unset"} />
      ),
  },
  {
    key: "mode",
    header: "Mode",
    cell: (row) =>
      row.dryRun ? (
        <StatusDot tone="info" label="Dry run" />
      ) : (
        <StatusDot tone="warn" label="Live" />
      ),
  },
  {
    key: "hop",
    header: "Hop",
    align: "right",
    cell: (row) => (
      <span className="ac-num tabular-nums" title={`Hop ${row.hop} of ${MAX_HOPS}. Hop 0 means a human or the scheduler started this run.`}>
        {row.hop}
      </span>
    ),
  },
  {
    key: "took",
    header: "Took",
    align: "right",
    cell: (row) => (
      <span
        className="ac-num tabular-nums whitespace-nowrap"
        title="Wall time from the clock pinned for the whole dispatch. When several rules answer one event, a later rule's span includes the earlier ones. Per-action timings are in the trace."
      >
        {took(row)}
      </span>
    ),
  },
  { key: "trace", header: "Step trace", cell: (row) => <Trace row={row} /> },
];

/* -------------------------------------------------------------------------- */
/* Filters                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The rail's window.
 *
 * `now` is a defaulted parameter rather than a `Date.now()` in the component,
 * because reading the clock during render is impure and the lint rule says so
 * — the same shape the reveal log's summariser uses.
 */
function since24h(now: number = Date.now()): Date {
  return new Date(now - 24 * 60 * 60 * 1000);
}

/** Rows a page shows; Older pages back from the last one. */
const RUN_PAGE = 200;

function filterHref(status: string, dry: string): string {
  const params = new URLSearchParams();
  // The defaults are left out of the URL so the bare path is the default view
  // and a copied link stays short.
  if (status !== "acted") params.set("status", status);
  if (dry !== "all") params.set("dry", dry);
  const query = params.toString();
  return `/admin/logs/automation/${query ? `?${query}` : ""}`;
}

function Chip({
  href,
  label,
  active,
  title,
}: {
  href: string;
  label: string;
  active: boolean;
  title?: string;
}) {
  return (
    <Link
      href={href}
      title={title}
      aria-current={active ? "true" : undefined}
      className="rounded-full border px-2.5 py-1 text-[length:var(--ac-text-xs)] font-semibold whitespace-nowrap capitalize transition-colors"
      style={{
        borderColor: active ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
        background: active ? "var(--ac-navy-50)" : "var(--ac-surface)",
        color: active ? "var(--ac-navy-700)" : "var(--ac-ink-2)",
      }}
    >
      {label}
    </Link>
  );
}

/* -------------------------------------------------------------------------- */
/* Page                                                                       */
/* -------------------------------------------------------------------------- */

export default async function AutomationRunsPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string | string[];
    dry?: string | string[];
    before?: string | string[];
    print?: string | string[];
  }>;
}) {
  // logs.view, not automation.manage: reading what happened is a lower bar than
  // changing what happens, and the person asked to explain a misfire is often
  // not the person allowed to edit the rule. Deny-by-404 comes from
  // requireCapability itself — a 403 would confirm the page exists.
  await requireCapability("logs.view");

  const params = await searchParams;
  const before = typeof params.before === "string" ? parseLogCursor(params.before) : undefined;
  const print = params.print === "1";
  // The same filter twice: this page (cursor applied) and the whole match (the export's question).
  const { statusKey, dryKey, where } = runFilter(params.status, params.dry, before);
  const matchWhere = runFilter(params.status, params.dry).where;

  const dayAgo = since24h();
  const [mayExport, showMoney] = await Promise.all([can("data.export"), can("money.view")]);

  let rows: Row[] = [];
  let hasOlder = false;
  let shownOf = 0;
  let matching = 0;
  let byStatus: Array<{ status: string; _count: { _all: number } }> = [];
  let rulesFired = 0;
  let dryRuns = 0;
  let loadError: string | null = null;

  try {
    /**
     * The rail is windowed to 24 hours and queried separately, NOT counted off
     * the 200 rows below.
     *
     * Counting a filtered, truncated page would make the metrics agree with
     * whatever the reader had clicked — "failed in 24h: 0" while the default
     * filter happened to exclude them is a worse answer than no metric at all.
     * Every label says "24h" for the same reason.
     */
    const [runRows, total, matchCount, statusRows, ruleRows, dryCount] = await Promise.all([
      prisma.automationRun.findMany({
        where,
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
        // One extra, to know whether an older page exists at all.
        take: RUN_PAGE + 1,
        select: {
          id: true,
          status: true,
          steps: true,
          error: true,
          dryRun: true,
          hop: true,
          subjectType: true,
          subjectId: true,
          startedAt: true,
          finishedAt: true,
          // Named column: a join carrying the rule's creator would drag a
          // StaffMember and its User row — and that row holds a passwordHash.
          rule: { select: { name: true } },
        },
      }),
      prisma.automationRun.count(),
      prisma.automationRun.count({ where: matchWhere }),
      prisma.automationRun.groupBy({
        by: ["status"],
        where: { startedAt: { gte: dayAgo } },
        _count: { _all: true },
        orderBy: { status: "asc" },
      }),
      prisma.automationRun.groupBy({
        by: ["ruleId"],
        where: { startedAt: { gte: dayAgo } },
        _count: { _all: true },
        orderBy: { ruleId: "asc" },
      }),
      prisma.automationRun.count({ where: { startedAt: { gte: dayAgo }, dryRun: true } }),
    ]);

    // A trace is whatever the engine wrote, and `logs.view` is not finance:
    // without money.view any money key in it is dropped before render.
    rows = runRows
      .slice(0, RUN_PAGE)
      .map((run) => (showMoney ? run : { ...run, steps: redactMoney(run.steps, run.subjectType) })) as Row[];
    hasOlder = runRows.length > RUN_PAGE;
    shownOf = total;
    matching = matchCount;
    byStatus = statusRows;
    rulesFired = ruleRows.length;
    dryRuns = dryCount;
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "Automation is not set up on this environment yet — the Phase 6 migration has not been run, so there is no run log to read."
      : error instanceof Error
        ? error.message
        : "Could not load the automation run log.";
  }

  const count = (status: RunStatus) =>
    byStatus.find((entry) => entry.status === status)?._count._all ?? 0;
  const runs24h = byStatus.reduce((sum, entry) => sum + entry._count._all, 0);

  const last = rows[rows.length - 1];
  const older = hasOlder && last ? logCursorToken({ at: last.startedAt, id: last.id }) : null;
  const here = withCursor(filterHref(statusKey, dryKey), before ? logCursorToken(before) : null);
  const exportable = Math.min(matching, EXPORT_APPROVAL_THRESHOLD);

  return (
    // Print drops the console chrome, the chips and the buttons; the counts,
    // the rows and their traces stay, the same render as the screen.
    <LogsFrame
      active="/admin/logs/automation/"
      title="Automation runs"
      description="Every run of every rule, with the step trace that explains it. A run is recorded whether it acted, declined, failed or was suppressed — that distinction only exists here."
      print={print}
      printHref={`${here}${here.includes("?") ? "&" : "?"}print=1`}
      caption={`${rows.length} runs · outcome: ${statusKey} · mode: ${dryKey}${before ? " · an older page" : ""}`}
      actions={
        mayExport && !loadError && exportable > 0 ? (
          <LogsExportButton
            noun={matching > exportable ? "newest matching runs" : "matching runs"}
            request={{ status: statusKey, dry: dryKey }}
            action={exportAutomationRunsAction}
            rowCount={exportable}
            needsApproval={false}
          />
        ) : null
      }
    >

      <MetricRail
        metrics={[
          { label: "Runs, 24h", value: runs24h },
          { label: "Failed, 24h", value: count("failed") },
          { label: "Dry runs, 24h", value: dryRuns },
          { label: "Rules fired, 24h", value: rulesFired },
          { label: "Ceiling trips, 24h", value: count("ceiling") },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Run log unavailable" detail={loadError} />
      ) : (
        <>
          <Panel className="mb-4">
            <p className="ac-section mb-2">What each outcome means</p>
            <dl className="grid gap-x-6 gap-y-1.5 text-[length:var(--ac-text-xs)] lg:grid-cols-2">
              {RUN_STATUSES.map((status) => (
                <div key={status} className="flex gap-2">
                  <dt className="shrink-0 font-semibold capitalize" style={{ color: "var(--ac-ink)" }}>
                    {status}
                  </dt>
                  <dd style={{ color: "var(--ac-ink-2)" }}>{STATUS_MEANING[status]}</dd>
                </div>
              ))}
            </dl>
          </Panel>

          <Ledger
            caption="Automation runs, newest first — when, which rule, what it acted on, the outcome, whether it was a dry run, its hop in a chain, how long it took, and the full step trace"
            columns={COLUMNS}
            rows={rows}
            getRowKey={(row) => row.id}
            getRowState={(row) => (isRunStatus(row.status) ? STATUS_SPINE[row.status] : "idle")}
            toolbar={
              print ? undefined : <>
                <span className="ac-section">Outcome</span>
                <Chip
                  href={filterHref("acted", dryKey)}
                  label="Acted"
                  active={statusKey === "acted"}
                  title="Everything except skipped — the runs that did something, or tried to."
                />
                {RUN_STATUSES.map((status) => (
                  <Chip
                    key={status}
                    href={filterHref(status, dryKey)}
                    label={status}
                    active={statusKey === status}
                    title={STATUS_MEANING[status]}
                  />
                ))}
                <Chip href={filterHref("all", dryKey)} label="All" active={statusKey === "all"} />

                <span className="ac-section ml-2">Mode</span>
                <Chip href={filterHref(statusKey, "all")} label="Either" active={dryKey === "all"} />
                <Chip
                  href={filterHref(statusKey, "yes")}
                  label="Dry run"
                  active={dryKey === "yes"}
                  title="Rehearsals only: nothing was written. The trace says what each action would have done."
                />
                <Chip
                  href={filterHref(statusKey, "no")}
                  label="Live"
                  active={dryKey === "no"}
                  title="Runs that took real action."
                />
              </>
            }
            banner={
              <p
                className="px-3 py-2 text-[length:var(--ac-text-xs)]"
                style={{ color: "var(--ac-ink-3)", borderBottom: "1px solid var(--ac-line)" }}
              >
                {before
                  ? `${rows.length} older run${rows.length === 1 ? "" : "s"} matching this filter, of ${matching} matching and ${shownOf} recorded in total.`
                  : rows.length === RUN_PAGE
                    ? `Newest ${RUN_PAGE} runs matching this filter, of ${matching} matching and ${shownOf} recorded in total.`
                    : `${rows.length} run${rows.length === 1 ? "" : "s"} match this filter, of ${shownOf} recorded in total.`}
                {statusKey === "acted" && " Skipped runs are excluded by default — use the Skipped chip to read them."}
                {!print && before && (
                  <>
                    {" "}
                    <Link href={filterHref(statusKey, dryKey)} className="font-semibold underline" style={{ color: "var(--ac-navy-500)" }}>
                      Newest
                    </Link>
                  </>
                )}
                {!print && older && (
                  <>
                    {" "}
                    <Link
                      href={withCursor(filterHref(statusKey, dryKey), older)}
                      className="font-semibold underline"
                      style={{ color: "var(--ac-navy-500)" }}
                    >
                      Older runs
                    </Link>
                  </>
                )}
              </p>
            }
            empty={{
              title: shownOf === 0 ? "Nothing has run yet" : "No runs match this filter",
              detail:
                shownOf === 0
                  ? "A rule writes a row here every time it is offered a subject, including when it declines. An empty log means no rule has been triggered — check that the rules are enabled and the scheduler is running."
                  : "Try the All chip, or widen the mode filter. Skipped runs are hidden unless you ask for them.",
            }}
          />
        </>
      )}
    </LogsFrame>
  );
}
