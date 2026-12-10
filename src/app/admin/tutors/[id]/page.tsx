import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { ViewAs } from "../../_components/ViewAs";
import { prisma } from "@/lib/db";

import { can, getStaffContext, requireCapability } from "../../_lib/access";
import { accountControlState } from "../../_lib/account-control";
import { recordActivity } from "../../_lib/audit";
import { scopeWhere, withScope } from "../../_lib/scope";
import {
  loadTutor360,
  type ActivityRow,
  type AuditSection,
  type AssetRow,
  type AvailabilityRow,
  type ClassesSection,
  type CurriculumRow,
  type EarningsSection,
  type PayoutsSection,
  type LocationRow,
  type MaskedValue,
  type ProfileSection,
  type ReviewsSection,
  type Section,
  type SectionFailure,
  type SessionsSection,
  type StudentsSection,
  type SubjectRow,
  type ThreadsSection,
  type Tutor360,
  type VerificationSection,
  type VisibilitySection,
} from "../../_lib/tutor-360";
import { AccountControls } from "../../_ui/AccountControls";
import { MetricRail, Panel } from "../../_ui/page-shell";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { buildHref } from "../../_ui/ledger-state";
import { BandStrip, Money, PersonChip, Ref, StatusDot, Timestamp, type DotTone } from "../../_ui/marks";
import { RevealField } from "../../_ui/RevealField";
import { TutorRecordTabs, type TutorRecordTab } from "./TutorRecordTabs";

export const dynamic = "force-dynamic";
export const metadata = { title: "Tutor record | IB Gram Admin" };

/**
 * One tutor, end to end.
 *
 * This replaced a page that showed a bio, five rows of subjects and a status
 * badge — everything it showed is still here, under Profile and Reach, and the
 * editor it linked to is still one click away. What is new is everything else
 * the business already knew about this person and had nowhere to look at:
 * documents, quality, students, sessions, money, threads and the audit trail.
 *
 * Sections load independently (see `loadTutor360`), so a panel that fails
 * fails alone. The open section is `?tab=` so a record can be linked to at the
 * part a colleague needs to see.
 */

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const STATUS_TONE: Record<string, DotTone> = {
  draft: "warn",
  active: "ok",
  paused: "info",
  archived: "idle",
};

const PUBLIC_STATE_TONE: Record<Tutor360["publicState"], DotTone> = {
  live: "ok",
  hidden: "warn",
  pending: "info",
  offline: "idle",
  deleted: "danger",
};

const PUBLIC_STATE_LABEL: Record<Tutor360["publicState"], string> = {
  live: "Live on the public site",
  hidden: "Hidden — profile paused",
  pending: "Not approved yet",
  offline: "Offline",
  deleted: "Deleted — in the recovery window",
};

const DOC_STATUS_TONE: Record<string, DotTone> = {
  pending: "warn",
  approved: "ok",
  rejected: "danger",
  "more-needed": "info",
};

/** Bytes as something a human reads. Defined outside any component. */
function fileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/* -------------------------------------------------------------------------- */
/* Small pieces                                                               */
/* -------------------------------------------------------------------------- */

function Card({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <Panel className="mb-4">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 className="ac-section" style={{ color: "var(--ac-ink-3)" }}>
          {title}
        </h2>
        {actions}
      </div>
      {children}
    </Panel>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div
      className="flex items-baseline justify-between gap-3 border-t py-1.5 first:border-t-0"
      style={{ borderColor: "var(--ac-line)", fontSize: "var(--ac-text-xs)" }}
    >
      <span className="shrink-0" style={{ color: "var(--ac-ink-3)" }}>
        {label}
      </span>
      <span className="min-w-0 text-right font-semibold" style={{ color: "var(--ac-ink)" }}>
        {value}
      </span>
    </div>
  );
}

function Prose({ label, body }: { label: string; body: string | null }) {
  if (!body?.trim()) return null;
  return (
    <div className="mb-3">
      <p className="ac-section mb-1" style={{ color: "var(--ac-ink-3)" }}>
        {label}
      </p>
      <p
        className="whitespace-pre-line"
        style={{ fontSize: "var(--ac-text-sm)", lineHeight: 1.6, color: "var(--ac-ink-2)" }}
      >
        {body}
      </p>
    </div>
  );
}

function Chips({ items, empty = "—" }: { items: string[]; empty?: string }) {
  if (items.length === 0) return <span style={{ color: "var(--ac-ink-3)" }}>{empty}</span>;
  return (
    <span className="inline-flex flex-wrap justify-end gap-1">
      {items.map((item) => (
        <span
          key={item}
          className="rounded-[var(--ac-radius-sm)] border px-1.5 py-0.5"
          style={{
            borderColor: "var(--ac-line)",
            background: "var(--ac-surface-2)",
            color: "var(--ac-ink-2)",
            fontSize: "var(--ac-text-micro)",
            fontWeight: 600,
          }}
        >
          {item}
        </span>
      ))}
    </span>
  );
}

/**
 * What a panel shows when its own query failed.
 *
 * Phrased differently for "the migration has not run" than for a real failure,
 * because one is a deploy step somebody has to take and the other is an
 * incident somebody has to look at.
 */
function SectionProblem({ failure }: { failure: SectionFailure }) {
  return (
    <p
      className="rounded-[var(--ac-radius-sm)] border p-3"
      style={{
        borderColor: failure.pending ? "var(--ac-line)" : "var(--ac-danger)",
        background: failure.pending ? "var(--ac-surface-2)" : "var(--ac-danger-50)",
        color: failure.pending ? "var(--ac-ink-2)" : "var(--ac-danger)",
        fontSize: "var(--ac-text-xs)",
      }}
    >
      {failure.error}
    </p>
  );
}

/** Render the section's data, or its error marker. */
function Guard<T>({ section, children }: { section: Section<T>; children: (data: T) => ReactNode }) {
  if (!section.ok) return <SectionProblem failure={section} />;
  return <>{children(section.data)}</>;
}

/** A masked contact detail, with the reveal control when the viewer needs one. */
function Contact({
  field,
  value,
  label,
  tutorId,
}: {
  field: "email" | "phone";
  value: MaskedValue;
  label: string;
  tutorId: string;
}) {
  if (value.masked === "—") return <span style={{ color: "var(--ac-ink-3)" }}>—</span>;
  if (value.value) return <span>{value.value}</span>;
  return (
    <RevealField
      masked={value.masked}
      subjectType="tutor"
      subjectId={tutorId}
      field={field}
      label={label}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* Panels                                                                     */
/* -------------------------------------------------------------------------- */

const SUBJECT_COLUMNS: Array<LedgerColumn<SubjectRow>> = [
  { key: "subjectName", header: "Subject", primary: true, cell: (row) => row.subjectName },
  { key: "curriculum", header: "Curriculum", cell: (row) => row.curriculum },
  { key: "level", header: "Level", cell: (row) => row.level ?? "—" },
  { key: "priority", header: "Priority", align: "right", cell: (row) => row.priority },
];

function ProfilePanel({
  tutor,
  profile,
  subjects,
  curriculums,
  locations,
}: {
  tutor: Tutor360;
  profile: Section<ProfileSection>;
  subjects: Section<SubjectRow[]>;
  curriculums: Section<CurriculumRow[]>;
  locations: Section<LocationRow[]>;
}) {
  // The five rows the previous version of this page showed, rebuilt from the
  // same tables it read. Teaching modes prefer the metadata list and fall back
  // to the primary service area's flags, which is what `getTutors` did.
  const ibProgrammes = curriculums.ok
    ? [...new Set(curriculums.data.filter((row) => row.curriculum === "IB").map((row) => row.programme).filter((value): value is string => Boolean(value)))]
    : [];
  const ibSubjects = subjects.ok
    ? subjects.data.filter((row) => row.curriculum === "IB").map((row) => row.subjectName)
    : [];
  const igcseSubjects = subjects.ok
    ? subjects.data.filter((row) => row.curriculum === "IGCSE").map((row) => row.subjectName)
    : [];
  const fallbackModes = locations.ok ? (locations.data[0]?.modes ?? []) : [];
  const teachingModes =
    profile.ok && profile.data.teachingModes.length > 0 ? profile.data.teachingModes : fallbackModes;
  const nearbySchools = locations.ok
    ? [...new Set(locations.data.map((row) => row.nearbySchoolName).filter((value): value is string => Boolean(value)))]
    : [];

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0">
        {/* The headline is not repeated here: it is already the page's own
            description, and two copies of one sentence read as two facts. */}
        <Card title="Profile copy">
          <Prose label="Bio" body={tutor.bio} />
          <Prose label="About" body={tutor.about} />
          {!tutor.headline && !tutor.bio && !tutor.about && (
            <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              No profile copy written yet.
            </p>
          )}
        </Card>

        <Card title="Subjects">
          <Guard section={subjects}>
            {(rows) => (
              <Ledger
                caption="Subjects this tutor teaches"
                columns={SUBJECT_COLUMNS}
                rows={rows}
                getRowKey={(row) => row.id}
                empty={{ title: "No subjects", detail: "Add them in the tutor editor." }}
              />
            )}
          </Guard>
        </Card>

        <Card title="Curriculums">
          <Guard section={curriculums}>
            {(rows) =>
              rows.length === 0 ? (
                <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                  No curriculum recorded.
                </p>
              ) : (
                <div>
                  {rows.map((row) => (
                    <Row
                      key={row.id}
                      label={row.programme ? `${row.curriculum} · ${row.programme}` : row.curriculum}
                      value={row.isPrimary ? "Primary" : "Also teaches"}
                    />
                  ))}
                </div>
              )
            }
          </Guard>
        </Card>
      </div>

      <aside className="min-w-0">
        <Card title="Teaching">
          <Row label="IB programmes" value={<Chips items={ibProgrammes} />} />
          <Row label="IB subjects" value={<Chips items={ibSubjects} />} />
          <Row label="IGCSE subjects" value={<Chips items={igcseSubjects} />} />
          <Row label="Teaching modes" value={<Chips items={teachingModes} />} />
          <Row label="Nearby schools" value={<Chips items={nearbySchools} />} />
        </Card>

        <Card title="Profile detail">
          <Guard section={profile}>
            {(data) =>
              !data.present ? (
                <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                  This tutor has no profile detail row yet.
                </p>
              ) : (
                <div>
                  <Row label="Education" value={data.education ?? "—"} />
                  <Row label="Success rate" value={data.successRate ?? "—"} />
                  <Row label="Response time" value={data.responseTime ?? "—"} />
                  <Row label="Availability" value={data.availabilityText ?? "—"} />
                  <Row label="Languages" value={<Chips items={data.languages} />} />
                  <Row label="Tags" value={<Chips items={data.tags} />} />
                  <Row label="Countries covered" value={<Chips items={data.countriesCovered} />} />
                  <Row
                    label="Qualifications"
                    value={<Chips items={data.qualifications.map((entry) => entry.title)} />}
                  />
                  {data.methodology && (
                    <div className="mt-3">
                      <Prose label="Methodology" body={data.methodology} />
                    </div>
                  )}
                </div>
              )
            }
          </Guard>
        </Card>
      </aside>
    </div>
  );
}

const LOCATION_COLUMNS: Array<LedgerColumn<LocationRow>> = [
  {
    key: "place",
    header: "Place",
    primary: true,
    cell: (row) =>
      [row.societyName, row.sectorName, row.areaName, row.cityName].filter(Boolean).join(", "),
  },
  { key: "modes", header: "Modes", cell: (row) => row.modes.join(" · ") || "—" },
  { key: "school", header: "Nearby school", hideOnMobile: true, cell: (row) => row.nearbySchoolName ?? "—" },
  {
    key: "radius",
    header: "Radius",
    align: "right",
    hideOnMobile: true,
    cell: (row) => (row.serviceRadiusKm == null ? "—" : `${row.serviceRadiusKm} km`),
  },
  {
    key: "isActive",
    header: "Active",
    cell: (row) => <StatusDot tone={row.isActive ? "ok" : "idle"} label={row.isActive ? "Yes" : "No"} />,
  },
  { key: "notes", header: "Travel notes", hideOnMobile: true, cell: (row) => row.notes ?? "—" },
];

const AVAILABILITY_COLUMNS: Array<LedgerColumn<AvailabilityRow>> = [
  {
    key: "day",
    header: "Day",
    primary: true,
    // Object.hasOwn is not needed here — dayOfWeek is an Int column, so the
    // index is a number and cannot reach Object.prototype.
    cell: (row) => DAY_NAMES[row.dayOfWeek] ?? `Day ${row.dayOfWeek}`,
  },
  { key: "time", header: "Window", cell: (row) => `${row.startTime}–${row.endTime}` },
  { key: "mode", header: "Mode", cell: (row) => row.mode },
  { key: "timezone", header: "Timezone", hideOnMobile: true, cell: (row) => row.timezone },
  {
    key: "isActive",
    header: "Active",
    cell: (row) => <StatusDot tone={row.isActive ? "ok" : "idle"} label={row.isActive ? "Yes" : "No"} />,
  },
];

const ASSET_COLUMNS: Array<LedgerColumn<AssetRow>> = [
  {
    key: "filename",
    header: "File",
    primary: true,
    cell: (row) => (
      <a href={row.url} target="_blank" rel="noreferrer" style={{ color: "var(--ac-navy-500)" }}>
        {row.filename}
      </a>
    ),
  },
  { key: "role", header: "Role", cell: (row) => row.role },
  { key: "mimeType", header: "Type", hideOnMobile: true, cell: (row) => row.mimeType },
  { key: "sizeBytes", header: "Size", align: "right", cell: (row) => fileSize(row.sizeBytes) },
];

function ReachPanel({
  locations,
  availability,
  assets,
  visibility,
}: {
  locations: Section<LocationRow[]>;
  availability: Section<AvailabilityRow[]>;
  assets: Section<AssetRow[]>;
  visibility: Section<VisibilitySection>;
}) {
  return (
    <div>
      <Card title="Service areas">
        <Guard section={locations}>
          {(rows) => (
            <Ledger
              caption="Where this tutor teaches"
              columns={LOCATION_COLUMNS}
              rows={rows}
              getRowKey={(row) => row.id}
              getRowState={(row) => (row.isActive ? "active" : "idle")}
              empty={{ title: "No service areas", detail: "Add one in the tutor editor." }}
            />
          )}
        </Guard>
      </Card>

      <Card title="Availability">
        <Guard section={availability}>
          {(rows) => (
            <Ledger
              caption="Weekly availability"
              columns={AVAILABILITY_COLUMNS}
              rows={rows}
              getRowKey={(row) => row.id}
              empty={{ title: "No availability set", detail: "The public profile falls back to the availability text." }}
            />
          )}
        </Guard>
      </Card>

      <Card
        title="Where the public sees this tutor"
        actions={
          <Link
            href="/admin/tutor-reach"
            style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}
          >
            Edit reach pages
          </Link>
        }
      >
        <Guard section={visibility}>
          {(data) => (
            <div>
              <Row label="Reach pages" value={`${data.reachPublished} live of ${data.reachTotal}`} />
              <Row
                label="Featured placements"
                value={
                  <Chips
                    items={data.placements
                      .filter((placement) => placement.isActive)
                      .map((placement) => placement.pageLabel || placement.pagePath)}
                    empty="Not featured anywhere"
                  />
                }
              />
              {data.reachPages.length > 0 && (
                <ul className="mt-3 space-y-1">
                  {data.reachPages.map((page) => (
                    <li
                      key={page.id}
                      className="flex items-baseline justify-between gap-3 border-t pt-1.5"
                      style={{ borderColor: "var(--ac-line)", fontSize: "var(--ac-text-xs)" }}
                    >
                      {/* The slug is not linked: /tutor-pages/<slug> is a
                          permanent redirect back to the tutor profile, so a
                          link here would look like a page of its own and go
                          nowhere new. Reach pages are edited on
                          /admin/tutor-reach, linked from the card heading. */}
                      <span className="min-w-0 truncate" style={{ color: "var(--ac-ink)" }}>
                        {page.title}
                      </span>
                      <span className="shrink-0" style={{ color: "var(--ac-ink-3)" }}>
                        {page.board} · {page.subject} · {page.status} · {page.wordCount} words
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </Guard>
      </Card>

      <Card title="Media">
        <Guard section={assets}>
          {(rows) => (
            <Ledger
              caption="Images and files attached to this tutor"
              columns={ASSET_COLUMNS}
              rows={rows}
              getRowKey={(row) => row.id}
              empty={{ title: "No media", detail: "Attach images from the media library in the editor." }}
            />
          )}
        </Guard>
      </Card>
    </div>
  );
}

function VerificationPanel({
  verification,
  quality,
  mayVerify,
}: {
  verification: Section<VerificationSection>;
  quality: Tutor360["sections"]["quality"];
  mayVerify: boolean;
}) {
  const documentColumns: Array<LedgerColumn<VerificationSection["rows"][number]>> = [
    { key: "kind", header: "Document", primary: true, cell: (row) => row.kind },
    {
      key: "file",
      header: "File",
      cell: (row) =>
        mayVerify ? (
          // The storage key is never public: this route checks the session,
          // demands `tutors.verify` and writes a DocumentView row before a
          // single byte leaves. `target=_blank` so the record stays open
          // behind the document.
          <a href={row.href} target="_blank" rel="noreferrer" style={{ color: "var(--ac-navy-500)" }}>
            {row.filename}
          </a>
        ) : (
          <span style={{ color: "var(--ac-ink-3)" }}>{row.filename}</span>
        ),
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => <StatusDot tone={DOC_STATUS_TONE[row.status] ?? "idle"} label={row.status} />,
    },
    { key: "size", header: "Size", align: "right", hideOnMobile: true, cell: (row) => fileSize(row.sizeBytes) },
    { key: "views", header: "Views", align: "right", cell: (row) => row.viewCount },
    { key: "uploaded", header: "Uploaded", cell: (row) => <Timestamp value={row.createdAt} /> },
    { key: "note", header: "Decision", hideOnMobile: true, cell: (row) => row.decisionNote ?? "—" },
  ];

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0">
        <Card title="Documents">
          <Guard section={verification}>
            {(data) => (
              <>
                {!mayVerify && (
                  <p className="mb-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                    You can see which documents exist but not open them. That needs the Verify tutors
                    capability — and every view is logged against your name.
                  </p>
                )}
                <Ledger
                  caption="Verification documents"
                  columns={documentColumns}
                  rows={data.rows}
                  getRowKey={(row) => row.id}
                  getRowState={(row) =>
                    row.status === "pending" ? "attention" : row.status === "approved" ? "done" : "idle"
                  }
                  empty={{
                    title: "No documents submitted",
                    detail: "Nothing has been uploaded for this tutor to verify.",
                  }}
                />
              </>
            )}
          </Guard>
        </Card>
      </div>

      <aside className="min-w-0">
        <Card title="Queue">
          <Guard section={verification}>
            {(data) => (
              <div>
                <Row label="Pending" value={data.pending} />
                <Row label="Approved" value={data.approved} />
                <Row label="Rejected" value={data.rejected} />
                <Row label="More needed" value={data.moreNeeded} />
              </div>
            )}
          </Guard>
        </Card>

        <Card title="Quality score">
          <Guard section={quality}>
            {(data) =>
              !data ? (
                <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                  Not scored yet. A band appears once the quality score has been computed for this
                  tutor.
                </p>
              ) : (
                <div>
                  <div className="mb-2">
                    <BandStrip band={data.band} label="Quality" />
                  </div>
                  <Row label="Score" value={data.score.toFixed(1)} />
                  {data.inputs.map((input) => (
                    <Row key={input.label} label={input.label} value={input.value.toFixed(1)} />
                  ))}
                  <Row label="Complaint penalty" value={data.complaintPenalty.toFixed(1)} />
                  <Row label="Computed" value={<Timestamp value={data.computedAt} />} />
                  {data.missingInputs.length > 0 && (
                    <p className="mt-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                      Missing when this was computed: {data.missingInputs.join(", ")}. A low band here
                      may be absent data rather than poor performance.
                    </p>
                  )}
                </div>
              )
            }
          </Guard>
        </Card>
      </aside>
    </div>
  );
}

function StudentsPanel({
  students,
  sessions,
  classes,
}: {
  students: Section<StudentsSection>;
  sessions: Section<SessionsSection>;
  classes: Section<ClassesSection>;
}) {
  const classColumns: Array<LedgerColumn<ClassesSection["rows"][number]>> = [
    { key: "subject", header: "Subject", primary: true, cell: (row) => row.subject },
    {
      key: "student",
      header: "Student",
      cell: (row) => {
        const name = row.student.value ?? row.student.masked;
        return row.studentHref ? (
          <Link href={row.studentHref} style={{ color: "var(--ac-navy-500)" }}>
            {name}
          </Link>
        ) : (
          name
        );
      },
    },
    { key: "scheduledAt", header: "Starts", cell: (row) => <Timestamp value={row.scheduledAt} /> },
    { key: "minutes", header: "Minutes", align: "right", hideOnMobile: true, cell: (row) => row.minutes },
    { key: "status", header: "Status", cell: (row) => row.status },
    { key: "tutorMark", header: "Tutor", hideOnMobile: true, cell: (row) => row.tutorMark ?? "—" },
    { key: "studentMark", header: "Student mark", cell: (row) => row.studentMark ?? "—" },
  ];

  const studentColumns: Array<LedgerColumn<StudentsSection["rows"][number]>> = [
    { key: "name", header: "Student", primary: true, cell: (row) => row.name.value ?? row.name.masked },
    { key: "email", header: "Email", cell: (row) => row.email.value ?? row.email.masked },
    { key: "demos", header: "Demos", align: "right", cell: (row) => row.demoCount },
    { key: "statuses", header: "Where it got to", hideOnMobile: true, cell: (row) => row.statuses.join(", ") },
    { key: "last", header: "Last request", cell: (row) => <Timestamp value={row.lastDemoAt} /> },
  ];

  const sessionColumns: Array<LedgerColumn<SessionsSection["rows"][number]>> = [
    { key: "subject", header: "Subject", primary: true, cell: (row) => row.subject },
    { key: "student", header: "Student", cell: (row) => row.student.value ?? row.student.masked },
    { key: "scheduledAt", header: "Scheduled", cell: (row) => <Timestamp value={row.scheduledAt} /> },
    { key: "status", header: "Status", cell: (row) => row.status },
    {
      key: "meet",
      header: "Meet link",
      hideOnMobile: true,
      cell: (row) => (row.hasMeetLink ? "Yes" : "—"),
    },
  ];

  return (
    <div>
      <Card title="Students">
        <Guard section={students}>
          {(data) => (
            <>
              <p className="mb-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                {data.demoTotal} demo request{data.demoTotal === 1 ? "" : "s"} in total
                {data.demoByStatus.length > 0 &&
                  ` — ${data.demoByStatus.map((entry) => `${entry.count} ${entry.status}`).join(", ")}`}
                .
              </p>
              <Ledger
                caption="Students who have asked for this tutor"
                columns={studentColumns}
                rows={data.rows}
                getRowKey={(row) => row.userId}
                empty={{
                  title: "No students yet",
                  detail: "Nobody has requested a demo with this tutor.",
                }}
              />
            </>
          )}
        </Guard>
      </Card>

      <Card title="Sessions">
        <Guard section={sessions}>
          {(data) => (
            <>
              <p className="mb-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                {data.total} booked session{data.total === 1 ? "" : "s"}
                {data.nextAt ? " · next " : ""}
                {data.nextAt && <Timestamp value={data.nextAt} />}
              </p>
              <Ledger
                caption="Booked sessions"
                columns={sessionColumns}
                rows={data.rows}
                getRowKey={(row) => row.id}
                getRowState={(row) =>
                  row.status === "cancelled" ? "danger" : row.status === "completed" ? "done" : "active"
                }
                empty={{
                  title: "No sessions",
                  detail: "Sessions appear here once a demo is confirmed on the tutor's own dashboard.",
                }}
              />
            </>
          )}
        </Guard>
      </Card>

      <Card title="Classes">
        <Guard section={classes}>
          {(data) => (
            <>
              <p className="mb-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                {data.total} class{data.total === 1 ? "" : "es"} on the register
                {data.byStatus.length > 0 && ` — ${data.byStatus.map((entry) => `${entry.count} ${entry.status}`).join(", ")}`}
                {data.nextAt ? " · next " : ""}
                {data.nextAt && <Timestamp value={data.nextAt} />}
              </p>
              <Ledger
                caption="Classes on the register, with the tutor's and the student's attendance"
                columns={classColumns}
                rows={data.rows}
                getRowKey={(row) => row.id}
                getRowState={(row) =>
                  row.status === "cancelled" || row.status === "no_show" ? "danger" : row.status === "completed" ? "done" : "active"
                }
                empty={{ title: "No classes", detail: "Classes appear here once one is scheduled for this tutor." }}
              />
            </>
          )}
        </Guard>
      </Card>
    </div>
  );
}

function MoneyPanel({ earnings, payouts }: { earnings: Section<EarningsSection>; payouts: Section<PayoutsSection> }) {
  const payoutColumns: Array<LedgerColumn<PayoutsSection["rows"][number]>> = [
    {
      key: "period",
      header: "Period",
      primary: true,
      cell: (row) => (
        <span>
          <Timestamp value={row.periodStart} /> – <Timestamp value={row.periodEnd} />
        </span>
      ),
    },
    { key: "sessions", header: "Classes", align: "right", hideOnMobile: true, cell: (row) => row.sessionCount },
    { key: "gross", header: "Gross", align: "right", hideOnMobile: true, cell: (row) => <Money amount={row.gross} currency={row.currency} /> },
    { key: "commission", header: "Commission", align: "right", hideOnMobile: true, cell: (row) => <Money amount={row.commission} currency={row.currency} /> },
    { key: "net", header: "Net", align: "right", cell: (row) => <Money amount={row.net} currency={row.currency} /> },
    { key: "status", header: "Status", cell: (row) => row.status },
    { key: "paidAt", header: "Paid", cell: (row) => (row.paidAt ? <Timestamp value={row.paidAt} /> : "—") },
  ];

  const paymentColumns: Array<LedgerColumn<EarningsSection["rows"][number]>> = [
    { key: "orderId", header: "Order", primary: true, cell: (row) => <Ref value={row.orderId} /> },
    { key: "customer", header: "Paid by", cell: (row) => row.customer.value ?? row.customer.masked },
    {
      key: "amount",
      header: "Amount",
      align: "right",
      cell: (row) => <Money amount={row.amount} currency={row.currency} />,
    },
    { key: "status", header: "Status", cell: (row) => row.status },
    { key: "paidAt", header: "Paid", cell: (row) => <Timestamp value={row.paidAt ?? row.createdAt} /> },
  ];

  return (
    <>
    <Card title="Money against this tutor">
      <Guard section={earnings}>
        {(data) =>
          // Never reached without `money.view`: the page leaves the Money tab
          // out for that viewer, and the loader does not query.
          !data.visible ? null : (
          <>
            <div className="mb-3 grid gap-3 sm:grid-cols-3">
              <Row label="Collected" value={<Money amount={data.grossPaid} currency={data.currency} />} />
              <Row
                label="This month"
                value={<Money amount={data.paidThisMonth} currency={data.currency} />}
              />
              <Row label="Last payment" value={<Timestamp value={data.lastPaidAt} />} />
            </div>
            {/* Said out loud because the figure above is money IN, and a page
                headed "earnings" invites reading it as money paid out. */}
            <p className="mb-3" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              These are payments students made for this tutor. What was paid out to the tutor is in
              Payouts below.
            </p>
            <Ledger
              caption="Payments naming this tutor"
              columns={paymentColumns}
              rows={data.rows}
              getRowKey={(row) => row.id}
              getRowState={(row) => (row.status === "paid" ? "done" : row.status === "failed" ? "danger" : "idle")}
              empty={{ title: "No payments", detail: "No payment has named this tutor yet." }}
            />
          </>
          )
        }
      </Guard>
    </Card>
    <Card title="Payouts">
      <Guard section={payouts}>
        {(data) =>
          !data.visible ? null : (
            <Ledger
              caption="Payout statements for this tutor, newest period first"
              columns={payoutColumns}
              rows={data.rows}
              getRowKey={(row) => row.id}
              getRowState={(row) => (row.status === "paid" ? "done" : row.status === "failed" ? "danger" : "idle")}
              empty={{ title: "No payouts", detail: "No payout statement has been drawn up for this tutor yet." }}
            />
          )
        }
      </Guard>
    </Card>
    </>
  );
}

function ReviewsPanel({
  reviews,
  editHref,
}: {
  reviews: Section<ReviewsSection>;
  editHref: string | null;
}) {
  const reviewColumns: Array<LedgerColumn<ReviewsSection["rows"][number]>> = [
    { key: "authorName", header: "Author", primary: true, cell: (row) => row.authorName },
    { key: "rating", header: "Rating", align: "right", cell: (row) => `${row.rating}/5` },
    { key: "quote", header: "Quote", cell: (row) => row.quote },
    { key: "curriculum", header: "Curriculum", hideOnMobile: true, cell: (row) => row.curriculum ?? "—" },
    { key: "status", header: "Status", cell: (row) => row.status },
    { key: "featured", header: "Featured", cell: (row) => (row.featured ? "Yes" : "—") },
    { key: "createdAt", header: "Added", hideOnMobile: true, cell: (row) => <Timestamp value={row.createdAt} /> },
  ];

  return (
    <Card
      title="Reviews"
      actions={
        editHref ? (
          <Link href={editHref} style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}>
            Edit reviews
          </Link>
        ) : undefined
      }
    >
      <Guard section={reviews}>
        {(data) => (
          <>
            <p className="mb-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              {data.total} review{data.total === 1 ? "" : "s"}
              {data.averageRating != null && ` · ${data.averageRating.toFixed(1)}/5 published average`}
              {data.byStatus.length > 0 &&
                ` · ${data.byStatus.map((entry) => `${entry.count} ${entry.status}`).join(", ")}`}
              {data.total > data.rows.length && ` — the ${data.rows.length} most recent are shown`}
            </p>
            <Ledger
              caption="Reviews of this tutor"
              columns={reviewColumns}
              rows={data.rows}
              getRowKey={(row) => row.id}
              getRowState={(row) => (row.status === "published" ? "active" : "attention")}
              empty={{ title: "No reviews", detail: "Add one from the tutor editor." }}
            />
          </>
        )}
      </Guard>
    </Card>
  );
}

function ThreadsPanel({ threads }: { threads: Section<ThreadsSection> }) {
  const threadColumns: Array<LedgerColumn<ThreadsSection["rows"][number]>> = [
    { key: "student", header: "Student", primary: true, cell: (row) => row.student.value ?? row.student.masked },
    { key: "messageCount", header: "Messages", align: "right", cell: (row) => row.messageCount },
    { key: "unread", header: "Unread by tutor", align: "right", cell: (row) => row.unreadFromStudent },
    { key: "status", header: "Status", cell: (row) => row.status },
    { key: "permanent", header: "Permanent", hideOnMobile: true, cell: (row) => (row.permanent ? "Yes" : "—") },
    { key: "lastMessageAt", header: "Last message", cell: (row) => <Timestamp value={row.lastMessageAt} /> },
  ];

  return (
    <Card title="Threads">
      <Guard section={threads}>
        {(data) => (
          <>
            <p className="mb-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              {data.total} thread{data.total === 1 ? "" : "s"}, {data.active} active. Message bodies are
              not shown here — read them on the conversations surface, where the read is logged.
            </p>
            <Ledger
              caption="Student conversations with this tutor"
              columns={threadColumns}
              rows={data.rows}
              getRowKey={(row) => row.id}
              getRowState={(row) => (row.unreadFromStudent > 0 ? "attention" : "idle")}
              empty={{
                title: "No threads",
                detail: "A thread opens when a demo is confirmed, so this tutor has none yet.",
              }}
            />
          </>
        )}
      </Guard>
    </Card>
  );
}

function AuditPanel({ audit, activity }: { audit: Section<AuditSection>; activity: Section<ActivityRow[]> }) {
  const auditColumns: Array<LedgerColumn<AuditSection["rows"][number]>> = [
    { key: "action", header: "Action", primary: true, cell: (row) => row.action },
    { key: "actor", header: "Who", cell: (row) => row.actor },
    { key: "reason", header: "Reason", cell: (row) => row.reason ?? "—" },
    {
      key: "changedFields",
      header: "Changed",
      hideOnMobile: true,
      cell: (row) => (row.changedFields.length === 0 ? "—" : row.changedFields.join(", ")),
    },
    { key: "createdAt", header: "When", cell: (row) => <Timestamp value={row.createdAt} /> },
  ];

  const activityColumns: Array<LedgerColumn<ActivityRow>> = [
    { key: "createdAt", header: "When", primary: true, cell: (row) => <Timestamp value={row.createdAt} /> },
    { key: "viewer", header: "Who", cell: (row) => row.viewer },
    { key: "path", header: "Page", cell: (row) => row.path },
  ];

  return (
    <>
    <Card
      title="Audit trail"
      actions={
        <Link href="/admin/audit-logs" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}>
          All audit logs
        </Link>
      }
    >
      <Guard section={audit}>
        {(data) => (
          <>
            <p className="mb-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              {data.total} recorded change{data.total === 1 ? "" : "s"} to this tutor
              {data.total > data.rows.length && ` — the ${data.rows.length} most recent are shown`}.
            </p>
            <Ledger
              caption="Every recorded change to this tutor"
              columns={auditColumns}
              rows={data.rows}
              getRowKey={(row) => row.id}
              empty={{
                title: "Nothing recorded yet",
                detail: "Changes made through the console appear here with who made them and why.",
              }}
            />
          </>
        )}
      </Guard>
    </Card>
    <Card title="Who looked at this record">
      <Guard section={activity}>
        {(rows) => (
          <Ledger
            caption="Console page views on this tutor, newest first"
            columns={activityColumns}
            rows={rows}
            getRowKey={(row) => row.id}
            empty={{ title: "No views logged", detail: "No console page view is logged against this tutor yet." }}
          />
        )}
      </Guard>
    </Card>
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* The page                                                                   */
/* -------------------------------------------------------------------------- */

const TAB_KEYS = [
  "profile",
  "reach",
  "verification",
  "students",
  "money",
  "reviews",
  "threads",
  "audit",
] as const;

type TabKey = (typeof TAB_KEYS)[number];

function activeTabFrom(query: Record<string, string | string[] | undefined>, showMoney: boolean): TabKey {
  const raw = Array.isArray(query.tab) ? query.tab[0] : query.tab;
  // Validated against the known list rather than trusted: the value comes from
  // the URL, and `panels[raw]` with raw = "__proto__" would hand React
  // Object.prototype to render. `?tab=money` without money.view opens the
  // profile, because that viewer has no Money tab.
  return TAB_KEYS.find((key) => key === raw && (key !== "money" || showMoney)) ?? "profile";
}

function badgeOf<T>(section: Section<T>, count: (data: T) => number | null): number | null {
  return section.ok ? count(section.data) : null;
}

export default async function AdminTutorRecord({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // The page this replaced had no gate at all — any signed-in admin, at any
  // level, could read a tutor's contact details off it.
  const staff = await requireCapability("people.view");

  const [{ id }, query] = await Promise.all([params, searchParams]);
  // A scoped operator's lists, search and inspector hold only their territory;
  // an id or public slug typed in for another city is "not found" here too.
  const territory = scopeWhere(staff, "tutors");
  if (territory && (await prisma.tutor.count({ where: withScope({ OR: [{ id }, { slug: id }] }, territory) })) === 0) {
    notFound();
  }
  // "Who opened this record" for the activity log; never blocks the render.
  void recordActivity({ path: `/admin/tutors/${id}`, entityType: "Tutor", entityId: id });

  let tutor: Tutor360 | null = null;
  let loadError: string | null = null;
  try {
    tutor = await loadTutor360(id);
  } catch (error) {
    // Only the identity query can land here; every section catches its own
    // failure. So this really is "the database is not reachable".
    loadError = error instanceof Error ? error.message : "Could not load this tutor.";
  }

  if (loadError) {
    return (
      <AdminShell>
        <AdminPageHeader eyebrow="Tutor record" title="Tutor" />
        <AdminEmptyState title="Database not reachable" detail={loadError} />
      </AdminShell>
    );
  }
  if (!tutor) notFound();

  const [mayEdit, mayVerify, control, viewer] = await Promise.all([
    can("tutors.edit"),
    can("tutors.verify"),
    accountControlState({ tutorId: tutor.id, userId: tutor.userId }).catch(() => null),
    getStaffContext(),
  ]);

  const basePath = `/admin/tutors/${tutor.id}`;
  const editHref = mayEdit ? `${basePath}/edit` : null;
  // Money is finance. Without money.view there is no Money tab at all — not a
  // tab that says the figures are withheld.
  const showMoney = staff.capabilities.has("money.view");
  const active = activeTabFrom(query, showMoney);
  const sections = tutor.sections;

  const quality = sections.quality.ok ? sections.quality.data : null;

  const tabs: TutorRecordTab[] = [
    {
      key: "profile",
      label: "Profile",
      href: buildHref(basePath, query, { tab: null }),
      badge: badgeOf(sections.subjects, (rows) => rows.length),
      alert: !sections.profile.ok || !sections.subjects.ok,
    },
    {
      key: "reach",
      label: "Reach & visibility",
      href: buildHref(basePath, query, { tab: "reach" }),
      badge: badgeOf(sections.visibility, (data) => data.reachTotal),
      alert: !sections.locations.ok || !sections.visibility.ok,
    },
    {
      key: "verification",
      label: "Verification",
      href: buildHref(basePath, query, { tab: "verification" }),
      badge: badgeOf(sections.verification, (data) => data.pending),
      alert: !sections.verification.ok,
    },
    {
      key: "students",
      label: "Students & sessions",
      href: buildHref(basePath, query, { tab: "students" }),
      badge: badgeOf(sections.students, (data) => data.rows.length),
      alert: !sections.students.ok || !sections.sessions.ok || !sections.classes.ok,
    },
    ...(showMoney
      ? [
          {
            key: "money",
            label: "Money",
            href: buildHref(basePath, query, { tab: "money" }),
            badge: badgeOf(sections.earnings, (data) => data.rows.length),
            alert: !sections.earnings.ok || !sections.payouts.ok,
          },
        ]
      : []),
    {
      key: "reviews",
      label: "Reviews",
      href: buildHref(basePath, query, { tab: "reviews" }),
      badge: badgeOf(sections.reviews, (data) => data.total),
      alert: !sections.reviews.ok,
    },
    {
      key: "threads",
      label: "Threads",
      href: buildHref(basePath, query, { tab: "threads" }),
      badge: badgeOf(sections.threads, (data) => data.total),
      alert: !sections.threads.ok,
    },
    {
      key: "audit",
      label: "Audit trail",
      href: buildHref(basePath, query, { tab: "audit" }),
      badge: badgeOf(sections.audit, (data) => data.total),
      alert: !sections.audit.ok,
    },
  ];

  const panels: Record<TabKey, ReactNode> = {
    profile: (
      <ProfilePanel
        tutor={tutor}
        profile={sections.profile}
        subjects={sections.subjects}
        curriculums={sections.curriculums}
        locations={sections.locations}
      />
    ),
    reach: (
      <ReachPanel
        locations={sections.locations}
        availability={sections.availability}
        assets={sections.assets}
        visibility={sections.visibility}
      />
    ),
    verification: (
      <VerificationPanel
        verification={sections.verification}
        quality={sections.quality}
        mayVerify={mayVerify}
      />
    ),
    students: <StudentsPanel students={sections.students} sessions={sections.sessions} classes={sections.classes} />,
    money: showMoney ? <MoneyPanel earnings={sections.earnings} payouts={sections.payouts} /> : null,
    reviews: <ReviewsPanel reviews={sections.reviews} editHref={editHref} />,
    threads: <ThreadsPanel threads={sections.threads} />,
    audit: <AuditPanel audit={sections.audit} activity={sections.activity} />,
  };

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Tutor profile"
        title={tutor.name}
        description={tutor.headline ?? undefined}
        actions={
          <>
            <Link
              href="/admin/tutors"
              className="rounded-[var(--ac-radius-sm)] border px-3 py-2 font-semibold"
              style={{
                borderColor: "var(--ac-line-strong)",
                color: "var(--ac-ink-2)",
                fontSize: "var(--ac-text-xs)",
              }}
            >
              All tutors
            </Link>
            {tutor.publicPath && (
              <a
                href={tutor.publicPath}
                target="_blank"
                rel="noreferrer"
                className="rounded-[var(--ac-radius-sm)] border px-3 py-2 font-semibold"
                style={{
                  borderColor: "var(--ac-line-strong)",
                  color: "var(--ac-ink-2)",
                  fontSize: "var(--ac-text-xs)",
                }}
              >
                Preview public page
              </a>
            )}
            {editHref && (
              <Link
                href={editHref}
                className="rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
                style={{
                  background: "var(--ac-navy-500)",
                  color: "var(--ac-surface)",
                  fontSize: "var(--ac-text-xs)",
                }}
              >
                Edit tutor
              </Link>
            )}
            {tutor.userId && !tutor.deletedAt && (
              <ViewAs ctx={viewer} userId={tutor.userId} label={tutor.name} returnTo={`${basePath}/`} />
            )}
          </>
        }
      />

      <MetricRail
        metrics={[
          { label: "Status", value: tutor.status },
          { label: "Verified", value: tutor.verified ? "Yes" : "No" },
          { label: "Quality band", value: quality ? `${quality.band}/7` : "Not scored" },
          { label: "Rating", value: tutor.rating == null ? "—" : tutor.rating.toFixed(1) },
          { label: "Reviews", value: tutor.reviewCount },
          { label: "Years", value: tutor.experienceYears ?? "—" },
        ]}
      />

      <div className="mb-5 grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Panel>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <PersonChip
              name={tutor.name}
              detail={tutor.ownerUsername ? `@${tutor.ownerUsername}` : tutor.slug}
              photoUrl={tutor.avatarUrl}
            />
            <div className="flex flex-wrap items-center gap-4" style={{ fontSize: "var(--ac-text-xs)" }}>
              <StatusDot tone={STATUS_TONE[tutor.status] ?? "idle"} label={tutor.status} />
              <StatusDot
                tone={tutor.verified ? "ok" : "warn"}
                label={tutor.verified ? "Verified" : "Not verified"}
              />
              <StatusDot
                tone={PUBLIC_STATE_TONE[tutor.publicState]}
                label={PUBLIC_STATE_LABEL[tutor.publicState]}
              />
              {quality ? (
                <BandStrip band={quality.band} label="Quality" />
              ) : (
                <span style={{ color: "var(--ac-ink-3)" }}>No quality band yet</span>
              )}
            </div>
          </div>
          <div className="mt-3 grid gap-x-6 sm:grid-cols-2">
            <Row
              label="Email"
              value={
                <Contact field="email" value={tutor.email} label={`${tutor.name}'s email`} tutorId={tutor.id} />
              }
            />
            <Row
              label="Phone"
              value={
                <Contact field="phone" value={tutor.phone} label={`${tutor.name}'s phone number`} tutorId={tutor.id} />
              }
            />
            {/* Finance (money.rates): the loader leaves both keys out without it. */}
            {tutor.currency !== undefined && (
              <Row
                label="Hourly rate"
                value={<Money amount={tutor.hourlyRate ?? null} currency={tutor.currency} />}
              />
            )}
            <Row label="Public URL" value={tutor.publicPath ? <Ref value={tutor.publicPath} /> : "—"} />
            <Row label="Joined" value={<Timestamp value={tutor.createdAt} />} />
            <Row label="Last updated" value={<Timestamp value={tutor.updatedAt} />} />
          </div>
        </Panel>

        <aside className="min-w-0">
          {control ? (
            <AccountControls
              tutorId={control.tutorId}
              userId={control.userId}
              personLabel={control.personLabel}
              status={control.status}
              deletedAt={control.deletedAt}
              daysRemaining={control.daysRemaining}
              lapsedOn={control.lapsedOn}
              activeSessions={control.activeSessions}
              canEdit={control.canEdit}
              canManageAccess={control.canManageAccess}
            />
          ) : (
            <Panel>
              <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                Account controls are unavailable — the account state could not be read.
              </p>
            </Panel>
          )}
        </aside>
      </div>

      <TutorRecordTabs tabs={tabs} active={active} panels={panels} />
    </AdminShell>
  );
}
