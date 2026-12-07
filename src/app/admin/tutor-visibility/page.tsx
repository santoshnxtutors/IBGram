import { prisma } from "@/lib/db";
import { parseTutorVisibilityPlacements, tutorVisibilityPageOptions } from "@/lib/cms/tutor-visibility";

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader } from "../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../_lib/access";
import { MetricRail, Panel, Section } from "../_ui/page-shell";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { PersonChip, Ref, StatusDot, type DotTone } from "../_ui/marks";
import { TutorVisibilityClient, type TutorOption, type SlotPlacement } from "./TutorVisibilityClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "Tutor visibility | IB Gram Admin" };

const TUTORS_PATH = "/admin/tutors";

/** One row of the ledger: a tutor sitting in one slot on one public page. */
type PlacementRow = {
  id: string;
  tutorId: string;
  tutorName: string;
  tutorSlug: string;
  tutorPhoto: string | null;
  tutorStatus: string;
  tutorApproved: boolean;
  pagePath: string;
  pageLabel: string;
  sortOrder: number;
};

/**
 * Tutor.status is a database value, so the lookup is guarded: a bare
 * `MAP[key]` answers `Object.prototype` for `"__proto__"`, which has shipped as
 * a truthy-but-wrong branch in this console before.
 */
const TUTOR_STATE: Record<string, { tone: DotTone; label: string }> = {
  active: { tone: "ok", label: "Live" },
  paused: { tone: "warn", label: "Tutor paused" },
  draft: { tone: "warn", label: "Tutor draft" },
  archived: { tone: "idle", label: "Tutor archived" },
};

/**
 * A pick is only as live as the tutor behind it.
 *
 * `getVisibleTutorsForPage` reads tutors that are active AND approved, and
 * falls back to the top-rated three when nothing matches. So a placement on a
 * paused or unapproved tutor is dropped on the public page without any error —
 * the operator's choice never ships and the old UI gave no hint of it. This
 * column is that hint.
 */
function pickState(row: PlacementRow): { tone: DotTone; label: string } {
  if (!row.tutorApproved) return { tone: "danger", label: "Not approved" };
  return Object.hasOwn(TUTOR_STATE, row.tutorStatus)
    ? TUTOR_STATE[row.tutorStatus]!
    : { tone: "idle", label: row.tutorStatus || "Not set" };
}

/** The saved label wins; the built-in options cover a path saved before labels
 *  existed, and a hand-typed custom path falls back to the path itself. */
function pageLabelFor(pagePath: string, saved?: string): string {
  const trimmed = saved?.trim();
  if (trimmed) return trimmed;
  return tutorVisibilityPageOptions.find((option) => option.path === pagePath)?.label ?? pagePath;
}

/**
 * Columns.
 *
 * No viewer-dependent build and no reveal controls: a placement carries a
 * tutor's public display name and slug, both of which already sit on the live
 * site, and no email, phone or address is selected on this page at all. Nothing
 * here needs `canSeeContactDetails`.
 *
 * Nothing is `sortable` either, and that is deliberate: every value below is
 * parsed out of `TutorProfile.metadata` JSON rather than read from a column, so
 * a sortable header would compile to an `orderBy` on a field Postgres cannot
 * order by.
 */
const COLUMNS: Array<LedgerColumn<PlacementRow>> = [
  {
    key: "tutor",
    header: "Tutor",
    width: "18rem",
    primary: true,
    cell: (row) => <PersonChip name={row.tutorName} detail={row.tutorSlug} photoUrl={row.tutorPhoto} />,
  },
  {
    key: "slot",
    header: "Slot",
    width: "10rem",
    align: "right",
    cell: (row) => <span className="ac-num">#{row.sortOrder}</span>,
  },
  {
    key: "path",
    header: "Page path",
    width: "22rem",
    hideOnMobile: true,
    cell: (row) => <Ref value={row.pagePath} />,
  },
  {
    key: "state",
    header: "Pick state",
    width: "10rem",
    cell: (row) => {
      const state = pickState(row);
      return <StatusDot tone={state.tone} label={state.label} />;
    },
  },
];

/**
 * Gated.
 *
 * Chooses which tutors the public homepage promotes. That is an edit to the live site, so it takes the same capability as editing a tutor.
 */
export default async function AdminTutorVisibilityPage() {
  await requireCapability("tutors.edit");

  let rows: PlacementRow[] = [];
  let eligibleTutors: TutorOption[] = [];
  let loadError: string | null = null;

  try {
    // Every tutor, not a page of them: placements live inside each profile's
    // metadata JSON, so there is no way to filter or count them in SQL. The
    // read is therefore the complete set, which is what lets the rail below
    // count from `rows` instead of a groupBy without being wrong on page two.
    const tutors = await prisma.tutor.findMany({
      where: { deletedAt: null },
      orderBy: { displayName: "asc" },
      // Never a blanket select: the Tutor row carries email and phone, and this
      // page has no business shipping either to the browser.
      select: {
        id: true,
        displayName: true,
        slug: true,
        status: true,
        approved: true,
        avatarUrl: true,
        profile: { select: { metadata: true } },
      },
    });

    rows = tutors
      .flatMap((tutor) =>
        parseTutorVisibilityPlacements(tutor.profile?.metadata)
          .filter((placement) => placement.isActive)
          .map((placement) => ({
            // A tutor appears once per page, so the pair is the real identity.
            id: `${placement.pagePath}#${tutor.id}`,
            tutorId: tutor.id,
            tutorName: tutor.displayName,
            tutorSlug: tutor.slug,
            tutorPhoto: tutor.avatarUrl,
            tutorStatus: tutor.status,
            tutorApproved: tutor.approved,
            pagePath: placement.pagePath,
            pageLabel: pageLabelFor(placement.pagePath, placement.pageLabel),
            sortOrder: placement.sortOrder,
          })),
      )
      // The Ledger only draws the bands; the rows have to arrive already
      // ordered by the band key or each page fragments into one band per row.
      .sort((a, b) => a.pagePath.localeCompare(b.pagePath) || a.sortOrder - b.sortOrder);

    // The same filter the old client applied before populating its dropdowns,
    // moved to the server so the picker cannot offer a tutor the public page
    // would then refuse to render.
    eligibleTutors = tutors
      .filter((tutor) => tutor.status === "active" && tutor.approved)
      .map((tutor) => ({ id: tutor.id, name: tutor.displayName, slug: tutor.slug }));
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "The tutor tables are not available on this environment yet."
      : error instanceof Error
        ? error.message
        : "Could not load tutor visibility.";
  }

  const pagesCurated = new Set(rows.map((row) => row.pagePath)).size;
  const tutorsPromoted = new Set(rows.map((row) => row.tutorId)).size;
  const brokenPicks = rows.filter((row) => pickState(row).tone !== "ok").length;
  const pageLabelByPath = new Map(rows.map((row) => [row.pagePath, row.pageLabel]));

  const slotPlacements: SlotPlacement[] = rows.map((row) => ({
    tutorId: row.tutorId,
    pagePath: row.pagePath,
    sortOrder: row.sortOrder,
  }));

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Tutors"
        title="Tutor visibility"
        description="Choose the top 3 tutor profiles shown on homepage, programme pages, IGCSE and course pages. Public pages fall back to the existing tutor cards when no visibility rule is saved."
      />

      <MetricRail
        metrics={[
          { label: "Eligible tutors", value: eligibleTutors.length },
          { label: "Pages curated", value: pagesCurated },
          { label: "Tutors promoted", value: tutorsPromoted },
          { label: "Picks not live", value: brokenPicks },
          { label: "Slots filled", value: rows.length },
        ]}
      />

      {/* The editor is not a list, so it stays a form rather than being forced
          into the table below — but it sits above it, because changing the picks
          is what an operator opens this page to do.

          It is hidden on a load failure on purpose: an empty picker with a live
          Save button posts `assignments: []`, which would clear every placement
          for the chosen page using data we were unable to read. */}
      {!loadError && (
        <Section label="Set the top 3">
          <Panel>
            <TutorVisibilityClient
              pageOptions={tutorVisibilityPageOptions}
              tutors={eligibleTutors}
              placements={slotPlacements}
            />
          </Panel>
        </Section>
      )}

      {/* A direct child of the content flow, not wrapped in a Section: the
          Ledger draws its own frame, and the visible heading this table needs
          goes in the Ledger's own toolbar — the same place
          /admin/tutor-applications puts the heading for each of its tables. */}
      <Ledger
        caption="Saved tutor placements, banded by public page: tutor, slot number, page path and whether the pick is live."
        columns={COLUMNS}
        rows={rows}
        getRowKey={(row) => row.id}
        getRowLabel={(row) => row.tutorName}
        getRowState={(row) => {
          const tone = pickState(row).tone;
          if (tone === "danger") return "danger";
          return tone === "ok" ? "idle" : "attention";
        }}
        // The tutor record, which is where a broken pick gets fixed. There is
        // no detail route for a placement itself, so nothing links to one.
        getRowHref={(row) => `${TUTORS_PATH}/${row.tutorId}`}
        groupBy="path"
        getGroupValue={(row) => row.pagePath}
        getGroupLabel={(value) => pageLabelByPath.get(value) ?? value}
        // No pager and no sort links: the set is bounded at three rows per
        // page path, and every value is parsed from JSON rather than ordered
        // by the database.
        toolbar={<h2 className="ac-section">Live placements</h2>}
        error={loadError}
        empty={{
          title: "No tutor picks saved yet",
          detail:
            "Pick up to three tutors above and save. Until then every public page shows its top-rated tutors instead.",
        }}
      />
    </AdminShell>
  );
}
