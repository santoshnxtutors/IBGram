/**
 * The tutor quality ranking board.
 *
 * Worst band first, because the board's job is to find the tutors who need
 * work rather than to congratulate the ones who don't. Every component score
 * that produced the band is on the row, so "band 2" is a sentence somebody can
 * finish — "band 2, because attendance is 31% and nothing is verified" — rather
 * than a number they have to take on faith.
 *
 * Rendering never recomputes. A GET that wrote would rewrite the table on every
 * page view, and the rows would change under the person paging through them.
 * Scores are written by a verification decision (that tutor, after the
 * commit), by the 5-minute sweep in `@/lib/quality/sweep` (never-scored first,
 * then anything older than a day), and by the "Recompute all" button below,
 * which marks every score due and runs a first batch. Each row shows when it
 * was last computed, so a stale one is visible rather than assumed fresh.
 */
import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { can, requireCapability } from "../_lib/access";
import { parseColumns } from "../_lib/saved-views";
import {
  COMPLETENESS_CHECKS,
  QUALITY_COMPONENT_SOURCES,
  loadQualityBoard,
  type TutorQualityRow,
} from "../_lib/quality";
import { ColumnPickerButton } from "../_ui/ColumnPicker";
import { Panel, MetricRail } from "../_ui/page-shell";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { applyColumnPreference, buildHref } from "../_ui/ledger-state";
import { BandStrip, StatusDot, Timestamp, TrackMeter } from "../_ui/marks";
import { ReasonActionButton } from "../_ui/ReasonActionButton";
import { countDueTutors, readRecomputeBefore } from "@/lib/quality/sweep";
import { recomputeAllQualityAction } from "./actions";
import {
  QUALITY_COMPONENTS,
  QUALITY_WEIGHTS,
  qualityInputLabel,
  type QualityComponent,
} from "@/lib/tutors/quality-score";

export const dynamic = "force-dynamic";
export const metadata = { title: "Tutor quality | IB Gram Admin" };

const BASE_PATH = "/admin/quality";

/**
 * What each band means in words. Colour alone would not survive a screenshot or
 * a colour-blind reader, and "band 3" on its own tells a new reviewer nothing.
 */
const BAND_LABELS: Record<number, string> = {
  1: "At risk",
  2: "At risk",
  3: "Below standard",
  4: "Adequate",
  5: "Good",
  6: "Strong",
  7: "Excellent",
};

function bandLabel(band: number): string {
  return Object.hasOwn(BAND_LABELS, band) ? BAND_LABELS[band]! : "Unbanded";
}

const STATUS_TONE: Record<string, "ok" | "warn" | "idle" | "danger"> = {
  active: "ok",
  draft: "warn",
  paused: "idle",
  archived: "danger",
};

/** Object.hasOwn, so a status of "__proto__" yields "idle" rather than an object. */
function statusTone(status: string): "ok" | "warn" | "idle" | "danger" {
  return Object.hasOwn(STATUS_TONE, status) ? STATUS_TONE[status]! : "idle";
}

/**
 * Which column holds which stored score, so the six cells are built from one
 * list. The key is narrowed to the number-valued columns, which makes a typo a
 * compile error rather than a cell rendering "NaN%".
 */
type ScoreKey =
  | "verificationScore"
  | "completenessScore"
  | "responseScore"
  | "conversionScore"
  | "attendanceScore"
  | "reviewScore";

const COMPONENT_COLUMNS: Array<{ component: QualityComponent; key: ScoreKey; header: string }> = [
  { component: "verification", key: "verificationScore", header: "Verification" },
  { component: "completeness", key: "completenessScore", header: "Profile" },
  { component: "response", key: "responseScore", header: "Response" },
  { component: "conversion", key: "conversionScore", header: "Conversion" },
  { component: "attendance", key: "attendanceScore", header: "Attendance" },
  { component: "review", key: "reviewScore", header: "Reviews" },
];

function toneFor(fraction: number): "ok" | "warn" | "danger" {
  return fraction >= 0.7 ? "ok" : fraction >= 0.4 ? "warn" : "danger";
}

/**
 * One component score.
 *
 * The unmeasured case is a word, not a 0%. The stored column really does hold
 * 0 for an unmeasured component — it is a non-nullable Float — so reading the
 * number without reading `missingInputs` alongside it would report "verification
 * 0%" for a tutor nobody has reviewed yet. That mistake is the reason this cell
 * exists instead of a plain percentage.
 */
function componentCell(row: TutorQualityRow, component: QualityComponent, value: number) {
  if (row.missingInputs.includes(component)) {
    return (
      <span
        className="whitespace-nowrap text-[length:var(--ac-text-xs)]"
        style={{ color: "var(--ac-ink-3)" }}
        title={`Not measured. ${QUALITY_COMPONENT_SOURCES[component]}`}
      >
        Unmeasured
      </span>
    );
  }

  const fraction = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  return (
    <span className="block min-w-[4rem]" title={QUALITY_COMPONENT_SOURCES[component]}>
      <span className="ac-num text-[length:var(--ac-text-xs)] font-semibold">{Math.round(fraction * 100)}%</span>
      <TrackMeter value={fraction * 100} tone={toneFor(fraction)} className="mt-1" />
    </span>
  );
}

function buildColumns(): Array<LedgerColumn<TutorQualityRow>> {
  return [
    {
      key: "tutor",
      header: "Tutor",
      primary: true,
      // Not sortable: `displayName` lives on Tutor, and the board's order-by
      // allow-list only names columns on TutorQuality. A header arrow that did
      // nothing would be worse than no arrow.
      cell: (row) => (
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate font-semibold">{row.tutorName}</span>
          <StatusDot tone={statusTone(row.tutorStatus)} label={row.tutorStatus} />
        </span>
      ),
    },
    {
      key: "band",
      header: "Band",
      sortable: true,
      cell: (row) => (
        <span className="flex min-w-0 flex-col gap-1">
          <BandStrip band={row.band} label={row.tutorName} />
          <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            {bandLabel(row.band)}
          </span>
        </span>
      ),
    },
    {
      key: "score",
      header: "Score",
      sortable: true,
      align: "right",
      cell: (row) => {
        const fraction = Number.isFinite(row.score) ? Math.max(0, Math.min(1, row.score)) : 0;
        return (
          <span className="block min-w-[4rem]">
            <span className="ac-num text-[length:var(--ac-text-sm)] font-semibold">{(fraction * 100).toFixed(1)}%</span>
            <TrackMeter value={fraction * 100} tone={toneFor(fraction)} className="mt-1" />
          </span>
        );
      },
    },
    ...COMPONENT_COLUMNS.map<LedgerColumn<TutorQualityRow>>(({ component, key, header }) => ({
      key,
      header,
      sortable: true,
      hideOnMobile: component !== "verification",
      cell: (row) => componentCell(row, component, row[key]),
    })),
    {
      key: "complaintPenalty",
      header: "Complaints",
      sortable: true,
      hideOnMobile: true,
      cell: (row) => {
        if (row.missingInputs.includes("complaints")) {
          return (
            <span
              className="whitespace-nowrap text-[length:var(--ac-text-xs)]"
              style={{ color: "var(--ac-ink-3)" }}
              title={QUALITY_COMPONENT_SOURCES.complaints}
            >
              Unmeasured
            </span>
          );
        }
        if (row.complaintPenalty <= 0) {
          return (
            <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              None
            </span>
          );
        }
        return (
          <span className="ac-num whitespace-nowrap text-[length:var(--ac-text-xs)] font-semibold" style={{ color: "var(--ac-danger)" }}>
            −{Math.round(row.complaintPenalty * 100)} pts
          </span>
        );
      },
    },
    {
      key: "measured",
      header: "Measured",
      // The confidence column. A band computed from two of seven inputs is a
      // guess, and a reviewer acting on it should be able to see that at a
      // glance instead of opening the row.
      cell: (row) => {
        const measured = 7 - row.missingInputs.length;
        const detail = row.missingInputs.length
          ? `Missing: ${row.missingInputs.map(qualityInputLabel).join(", ")}`
          : "Every input measured.";
        return (
          <span className="whitespace-nowrap" title={detail}>
            <span className="ac-num text-[length:var(--ac-text-xs)] font-semibold">{measured} of 7</span>
            <TrackMeter value={(measured / 7) * 100} tone={measured >= 5 ? "ok" : measured >= 3 ? "warn" : "danger"} className="mt-1" />
          </span>
        );
      },
    },
    {
      key: "computedAt",
      header: "Computed",
      sortable: true,
      hideOnMobile: true,
      cell: (row) => <Timestamp value={row.computedAt} />,
    },
  ];
}

export default async function AdminTutorQualityPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("people.view");
  const query = await searchParams;

  let board: Awaited<ReturnType<typeof loadQualityBoard>> | null = null;
  let loadError: string | null = null;
  try {
    board = await loadQualityBoard(query);
  } catch (error) {
    loadError = error instanceof Error ? error.message : "Could not load the quality board.";
  }

  // What the sweep still has to do, and when "Recompute all" was last pressed.
  // Read only when the board itself loaded: on an unmigrated database both
  // would fail the same way, and the empty state already says why.
  const mayRecompute = await can("tutors.edit");
  let due: number | null = null;
  let recomputeBefore: Date | null = null;
  if (board && !board.unavailable) {
    try {
      [due, recomputeBefore] = await Promise.all([countDueTutors(new Date()), readRecomputeBefore()]);
    } catch (error) {
      console.error("[quality] could not read the sweep backlog", error);
    }
  }

  const rows = board?.rows ?? [];
  const total = board?.total ?? 0;
  const distribution = board?.distribution ?? {};
  const allColumns = buildColumns();
  const selectedColumns = parseColumns(query.cols);
  const columns = applyColumnPreference(allColumns, selectedColumns);

  // Banding the table by band is only honest while band is the primary order —
  // ordered by score, the rows interleave and every row would get its own band
  // header. The Ledger draws headers but does not sort, so this has to be
  // decided here.
  const sortedByBand = (board?.sort.length ?? 0) === 0 || board?.sort[0]?.key === "band";

  const inBand = (band: number) => (Object.hasOwn(distribution, band) ? distribution[band]! : 0);
  const atRisk = inBand(1) + inBand(2) + inBand(3);
  const healthy = inBand(5) + inBand(6) + inBand(7);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="People"
        title="Tutor quality"
        description="One band per tutor, computed from verification, profile completeness, response time, demo conversion, attendance, reviews and complaints. Worst band first — this is a work queue, not a leaderboard."
      />

      <MetricRail
        metrics={[
          { label: "Scored tutors", value: total, href: BASE_PATH },
          // No href: this board has no filter param, and a link that only
          // re-sorted would look like it had filtered and quietly lied.
          { label: "Band 1–3 (needs work)", value: atRisk },
          { label: "Band 4", value: inBand(4) },
          { label: "Band 5–7", value: healthy },
          { label: "Never computed", value: board?.neverComputed ?? 0 },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Database not reachable" detail={loadError} />
      ) : board?.unavailable ? (
        <AdminEmptyState
          title="Quality scores are not available yet"
          detail="The tutor_quality table has not been created in this database. Once the Phase 3 migration is applied, the backfill fills this board."
        />
      ) : (
        <Ledger
          caption="Tutor quality bands"
          columns={columns}
          rows={rows}
          getRowKey={(row) => row.tutorId}
          getRowLabel={(row) => row.tutorName}
          // Straight to the tutor's record in the existing tutors ledger rather
          // than a second inspector built for this page.
          getRowHref={(row) => buildHref("/admin/tutors", {}, { inspect: row.tutorId })}
          getRowState={(row) => (row.band <= 2 ? "danger" : row.band <= 3 ? "attention" : "idle")}
          multiSort={board?.sort ?? []}
          groupBy={sortedByBand ? "band" : null}
          getGroupValue={(row) => String(row.band)}
          getGroupLabel={(value) => `Band ${value} — ${bandLabel(Number(value))}`}
          basePath={BASE_PATH}
          query={query}
          total={total}
          pageState={board?.page}
          toolbar={
            <div className="flex flex-wrap items-center justify-end gap-2">
              <ColumnPickerButton
                columns={allColumns.map((column) => ({
                  key: column.key,
                  header: column.header,
                  primary: column.primary,
                }))}
                selected={selectedColumns}
                basePath={BASE_PATH}
                query={query}
              />
            </div>
          }
          empty={{
            title: board?.neverComputed ? "No tutor has been scored yet" : "No tutors to score",
            detail: board?.neverComputed
              ? `${board.neverComputed} live tutors have no quality score yet. The sweep scores them a batch at a time every few minutes, never-scored tutors first; a verification decision scores that tutor at once.`
              : "Scores appear here as tutors are added and measured.",
          }}
        />
      )}

      {board && !board.unavailable && (
        <Panel className="mt-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 max-w-prose">
              <h2 className="ac-section">Keeping scores current</h2>
              <p className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                A sweep recomputes a batch every few minutes: tutors never scored first, then any score older than a day.{" "}
                {due === null
                  ? "The backlog could not be read just now."
                  : due === 0
                    ? "Nothing is waiting."
                    : `${due} ${due === 1 ? "tutor is" : "tutors are"} waiting for it.`}
              </p>
              <p className="mt-1 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                {recomputeBefore ? (
                  <>
                    Last &ldquo;Recompute all&rdquo;: <Timestamp value={recomputeBefore} />
                  </>
                ) : (
                  "“Recompute all” has not been used."
                )}
              </p>
            </div>
            {mayRecompute && (
              <ReasonActionButton
                label="Recompute all"
                title="Recompute every tutor's quality score"
                detail="Every stored score becomes due. The first 25 are recomputed now and the sweep does the rest over the next few hours. Each recompute writes its own audit row."
                confirmLabel="Recompute all"
                fields={{}}
                action={recomputeAllQualityAction}
              />
            )}
          </div>
        </Panel>
      )}

      <Panel className="mt-6">
        <h2 className="ac-section">How the band is produced</h2>
        <p className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          A weighted mean of the components below, less up to 45 points for upheld complaints, mapped onto seven equal
          slices. An input nobody has measured yet leaves the formula instead of scoring zero, so a new tutor is
          unmeasured rather than bad — the <strong>Measured</strong> column says how much of the band is actually
          evidence.
        </p>
        <dl className="mt-3 grid gap-x-6 gap-y-2 md:grid-cols-2">
          {QUALITY_COMPONENTS.map((component) => (
            <div key={component} className="flex flex-col gap-0.5 border-t pt-2" style={{ borderColor: "var(--ac-line)" }}>
              <dt className="flex items-baseline justify-between gap-2 text-[length:var(--ac-text-sm)] font-semibold">
                <span>{qualityInputLabel(component)}</span>
                <span className="ac-num text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                  {Math.round(QUALITY_WEIGHTS[component] * 100)}%
                </span>
              </dt>
              <dd className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                {QUALITY_COMPONENT_SOURCES[component]}
              </dd>
            </div>
          ))}
          <div className="flex flex-col gap-0.5 border-t pt-2" style={{ borderColor: "var(--ac-line)" }}>
            <dt className="text-[length:var(--ac-text-sm)] font-semibold">{qualityInputLabel("complaints")}</dt>
            <dd className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              {QUALITY_COMPONENT_SOURCES.complaints}
            </dd>
          </div>
        </dl>
        <p className="mt-3 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          Profile completeness counts {COMPLETENESS_CHECKS} checks. Bands are seven equal slices of the score, so band 4
          is the midpoint and is also where a tutor with nothing measured sits.
        </p>
      </Panel>
    </AdminShell>
  );
}
