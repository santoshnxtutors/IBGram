import { prisma } from "@/lib/db";
import { TUTOR_APPLICATION_TITLE } from "@/lib/tutor-applications";

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader, adminFilterHref } from "../_components/AdminPrimitives";
import { can, canSeeContactDetails, isMissingTableError, requireCapability } from "../_lib/access";
import { maskEmail, maskPhone } from "../_lib/masking";
import { MetricRail } from "../_ui/page-shell";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { offsetFor, parseMultiSort, parsePage, toPrismaOrderBy } from "../_ui/ledger-state";
import { PersonChip, StatusDot, Timestamp, type DotTone } from "../_ui/marks";
import { DeleteApplicationButton } from "./DeleteApplicationButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "New tutor apps | IB Gram Admin" };

const BASE_PATH = "/admin/new-tutor-apps";

/**
 * Applications from the public "Join as tutor" page.
 *
 * These are JobApplication rows written with jobId null and a fixed
 * jobTitleSnapshot, so that pair is the only thing separating a tutor
 * application from an application to a real job posting. Every query on this
 * page carries it — including the counts, or a metric would quietly include
 * applications to the open roles.
 */
const BASE_WHERE = { jobId: null, jobTitleSnapshot: TUTOR_APPLICATION_TITLE } as const;

/** The tutor-specific answers live in answersJson, which Prisma types as JSON. */
type TutorAnswers = {
  country?: string;
  state?: string;
  city?: string;
  addressLine?: string;
  postalCode?: string;
  curricula?: string[];
  subjects?: string;
  highestQualification?: string;
  university?: string;
  teachingModes?: string[];
  feesRange?: string;
  availability?: string;
};

/** Exactly the fields `select` below returns. */
type Row = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  experienceYears: number | null;
  linkedInUrl: string | null;
  resumeUrl: string | null;
  resumeFilename: string | null;
  photoUrl: string | null;
  coverLetter: string | null;
  status: string;
  createdAt: Date;
  answersJson: unknown;
};

/**
 * SECURITY: these keys go straight into `orderBy: { [key]: dir }`, so the
 * allow-list IS the security boundary. Every entry is a real column on
 * JobApplication; the applicant's display name is not one of them, because it
 * is firstName and lastName joined and ordering by it would 500.
 */
const SORTABLE_KEYS = ["createdAt", "status", "experienceYears"] as const;

/** The JobApplicationStatus enum, mapped onto the only five tones there are. */
const STATUS_TONE: Record<string, DotTone> = {
  received: "warn", // nobody has looked at it yet
  reviewing: "info",
  shortlisted: "ok",
  hired: "ok",
  rejected: "danger",
  withdrawn: "idle", // over, neutrally
};

const STATUS_LABEL: Record<string, string> = {
  received: "Received",
  reviewing: "Reviewing",
  shortlisted: "Shortlisted",
  hired: "Hired",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};

/** `Object.hasOwn`, never a bare lookup: `STATUS_TONE["__proto__"]` is truthy. */
function statusTone(value: string): DotTone {
  return Object.hasOwn(STATUS_TONE, value) ? STATUS_TONE[value]! : "idle";
}

function statusLabel(value: string): string {
  if (!value) return "Not set";
  return Object.hasOwn(STATUS_LABEL, value) ? STATUS_LABEL[value]! : value;
}

/**
 * The two views the metric tiles link to, still on the `?show=` param the card
 * page used, so a bookmarked or shared link lands on the same list.
 *
 * Matched by equality rather than looked up by the raw query value, so
 * `?show=__proto__` resolves to nothing instead of to Object.prototype.
 */
const VIEW_WHERE = {
  received: { status: "received" },
  resume: { resumeUrl: { not: null } },
} as const;

type ViewKey = keyof typeof VIEW_WHERE;

function parseView(value: string | string[] | undefined): ViewKey | null {
  return value === "received" || value === "resume" ? value : null;
}

/** One name per row, used by the primary cell AND by getRowLabel. */
function displayName(row: Row): string {
  const name = [row.firstName, row.lastName].filter(Boolean).join(" ").trim();
  return name || "Unnamed applicant";
}

/**
 * answersJson is whatever the public form posted, so it is narrowed rather than
 * cast: a row holding a JSON array or a bare string would otherwise crash every
 * cell that reads a property off it.
 */
function answersOf(row: Row): TutorAnswers {
  const value = row.answersJson;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as TutorAnswers;
}

function joined(parts: Array<string | null | undefined>, separator = ", "): string {
  const text = parts.filter(Boolean).join(separator).trim();
  return text || "—";
}

/**
 * Columns, built for who is looking.
 *
 * An owner or lead reads contact details directly — see `canSeeContactDetails`.
 * Everyone else gets the masked value, built per viewer rather than masked in
 * CSS, so the masked string is all that ever reaches the browser and the real
 * address is not in the page source for anybody who opens dev tools.
 *
 * No RevealField here, deliberately. The server allow-list in
 * `_lib/reveal-actions.ts` accepts only tutor / student / user / lead subjects,
 * and a JobApplication is none of them — it carries its own email and phone and
 * has no link to a User row. A reveal control would be a button the server
 * always refuses, which is worse than an honest mask. Extending that allow-list
 * is a server change, not a page rebuild.
 */
function buildColumns(showContact: boolean, mayDelete: boolean): Array<LedgerColumn<Row>> {
  const columns: Array<LedgerColumn<Row>> = [
    {
      // FIRST entry and the only primary one: it is the row's <th scope="row">
      // and the mobile card's heading. The detail line is the applicant's city,
      // never a contact detail.
      key: "name",
      header: "Applicant",
      width: "16rem",
      primary: true,
      cell: (row) => {
        const answers = answersOf(row);
        const where = [answers.city, answers.state].filter(Boolean).join(", ");
        return <PersonChip name={displayName(row)} detail={where || undefined} />;
      },
    },
    {
      key: "email",
      header: "Email",
      width: "14rem",
      cell: (row) => (showContact ? row.email || "—" : maskEmail(row.email)),
    },
    {
      key: "phone",
      header: "Phone",
      width: "11rem",
      hideOnMobile: true,
      cell: (row) => (showContact ? row.phone || "—" : maskPhone(row.phone)),
    },
    {
      key: "subjects",
      header: "Subjects",
      width: "13rem",
      hideOnMobile: true,
      cell: (row) => answersOf(row).subjects || "—",
    },
    {
      key: "curricula",
      header: "Curricula",
      width: "13rem",
      hideOnMobile: true,
      cell: (row) => joined(answersOf(row).curricula ?? []),
    },
    {
      key: "qualification",
      header: "Qualification",
      width: "14rem",
      hideOnMobile: true,
      cell: (row) => {
        const answers = answersOf(row);
        return joined([answers.highestQualification, answers.university], " — ");
      },
    },
    {
      key: "experienceYears",
      header: "Experience",
      width: "7.5rem",
      align: "right",
      sortable: true,
      cell: (row) => (row.experienceYears == null ? "—" : `${row.experienceYears} yrs`),
    },
    {
      key: "fees",
      header: "Fees",
      width: "7.5rem",
      hideOnMobile: true,
      cell: (row) => answersOf(row).feesRange || "—",
    },
    {
      key: "modes",
      header: "Modes",
      width: "8.5rem",
      hideOnMobile: true,
      cell: (row) => joined(answersOf(row).teachingModes ?? []),
    },
    {
      key: "availability",
      header: "Availability",
      width: "13rem",
      hideOnMobile: true,
      cell: (row) => answersOf(row).availability || "—",
    },
    {
      key: "pitch",
      header: "Cover letter",
      width: "14rem",
      hideOnMobile: true,
      // Clamped rather than dropped: it is the only thing the applicant wrote in
      // their own words, and an unclamped one made a row twenty lines tall.
      cell: (row) =>
        row.coverLetter ? (
          <span className="line-clamp-3 whitespace-pre-line">{row.coverLetter}</span>
        ) : (
          "—"
        ),
    },
    {
      // One cell, because "what they attached" is one fact. The hrefs are the
      // stored values untouched — /admin/api/documents/<key> holds a capability
      // and logs the read, and rewriting it to /uploads would serve somebody's
      // CV publicly.
      key: "files",
      header: "Files",
      width: "7.5rem",
      cell: (row) => {
        const files = [
          row.resumeUrl ? { href: row.resumeUrl, label: "CV", title: row.resumeFilename } : null,
          row.photoUrl ? { href: row.photoUrl, label: "Photo", title: null } : null,
          row.linkedInUrl ? { href: row.linkedInUrl, label: "LinkedIn", title: null } : null,
        ].filter((file): file is { href: string; label: string; title: string | null } => file !== null);
        if (files.length === 0) return "—";
        return (
          <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
            {files.map((file) => (
              <a
                key={file.label}
                href={file.href}
                target="_blank"
                rel="noreferrer"
                title={file.title ?? undefined}
                className="underline"
                style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}
              >
                {file.label}
              </a>
            ))}
          </span>
        );
      },
    },
    {
      key: "status",
      header: "Status",
      width: "10rem",
      sortable: true,
      cell: (row) => <StatusDot tone={statusTone(row.status)} label={statusLabel(row.status)} />,
    },
    {
      key: "createdAt",
      header: "Received",
      width: "7.5rem",
      sortable: true,
      cell: (row) => <Timestamp value={row.createdAt} />,
    },
  ];

  // The delete endpoint holds `tutors.edit` and answers 404 without it, so the
  // button is rendered only for someone who can actually use it. A read-only
  // reviewer gets no control rather than one that fails as a missing route.
  if (mayDelete) {
    columns.push({
      key: "remove",
      header: "Remove",
      width: "7.5rem",
      cell: (row) => <DeleteApplicationButton id={row.id} name={displayName(row)} />,
    });
  }

  return columns;
}

export default async function AdminNewTutorAppsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // THE GATE IS THE FIRST STATEMENT.
  //
  // This page enforced nothing beyond "is signed in". `AdminShell` calls
  // `requireAdminSession`, which authenticates and redirects — it reads no
  // capability — and it is a CHILD of the returned JSX, so every query on the
  // page had already run by the time it rendered. An under-privileged staff
  // member who typed the URL got the full page; the rail hiding the link was
  // the only thing standing in the way, and hiding is a courtesy, never the
  // boundary. requireCapability calls notFound(), so refusal now looks like a
  // missing route and nothing — not a query, not a count — runs above it.
  await requireCapability("people.view");
  const query = await searchParams;

  const view = parseView(query.show);
  const where = view ? { ...BASE_WHERE, ...VIEW_WHERE[view] } : BASE_WHERE;

  const sort = parseMultiSort(query, SORTABLE_KEYS);
  const page = parsePage(query);
  const orderBy = sort.length > 0 ? toPrismaOrderBy(sort) : [{ createdAt: "desc" as const }];

  let rows: Row[] = [];
  let total = 0;
  let counts: Array<{ status: string; count: number }> = [];
  let withResume = 0;
  let loadError: string | null = null;

  try {
    const [found, matching, grouped, resumes] = await Promise.all([
      prisma.jobApplication.findMany({
        where,
        orderBy,
        skip: offsetFor(page),
        take: page.pageSize,
        // Never a blanket select: the row also carries adminNotes and the
        // consent flag, which this table has no business shipping.
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          experienceYears: true,
          linkedInUrl: true,
          resumeUrl: true,
          resumeFilename: true,
          photoUrl: true,
          coverLetter: true,
          status: true,
          createdAt: true,
          answersJson: true,
        },
      }),
      // A separate count, not `rows.length`: with a page size of 50 the latter
      // is 50 however many match, and every "N matching" downstream is wrong.
      prisma.jobApplication.count({ where }),
      // Counts for the rail come from the DB across ALL tutor applications, not
      // from the page of rows on screen.
      prisma.jobApplication.groupBy({ by: ["status"], where: BASE_WHERE, _count: { _all: true } }),
      prisma.jobApplication.count({ where: { ...BASE_WHERE, resumeUrl: { not: null } } }),
    ]);
    rows = found as Row[];
    total = matching;
    counts = grouped.map((entry) => ({ status: entry.status, count: entry._count._all }));
    withResume = resumes;
  } catch (error) {
    // isMissingTableError is matched by CODE (P2021/42P01) and means only "not
    // migrated here" — every other failure keeps its own message.
    loadError = isMissingTableError(error)
      ? "The application tables are not available on this environment yet."
      : error instanceof Error
        ? error.message
        : "Could not load tutor applications.";
  }

  const [showContact, mayDelete] = await Promise.all([canSeeContactDetails(), can("tutors.edit")]);
  const columns = buildColumns(showContact, mayDelete);

  const byStatus = (value: string) => counts.find((entry) => entry.status === value)?.count ?? 0;
  const allCount = counts.reduce((sum, entry) => sum + entry.count, 0);
  // Clicking the active metric clears the filter, and changing the filter drops
  // ?page/?sort — staying on page 7 of a different result set is a bug.
  const filterHref = (value: string) =>
    adminFilterHref(BASE_PATH, { show: view ?? undefined }, "show", value);

  return (
    <AdminShell>
      <AdminPageHeader
        // "Tutors", the eyebrow the other three tutor queues carry
        // (/admin/tutor-signups, /admin/tutor-applications,
        // /admin/tutor-visibility) — not "Hiring", which belongs to the
        // open-roles table, and not "People", which read as a fourth section
        // for what is the same queue seen from a different form.
        eyebrow="Tutors"
        title="New tutor apps"
        description="Everybody who applied through the public Join as Tutor page. Work the Received ones top-down: read what they wrote, open their CV, and delete the applications that are going nowhere."
      />

      <MetricRail
        metrics={[
          { label: "All applications", value: allCount, href: BASE_PATH, active: !view },
          {
            label: "Awaiting review",
            value: byStatus("received"),
            href: filterHref("received"),
            active: view === "received",
          },
          {
            label: "With CV attached",
            value: withResume,
            href: filterHref("resume"),
            active: view === "resume",
          },
          { label: "Matching filter", value: total }, // no href: it is already the view
        ]}
      />

      <Ledger
        caption="Tutor applications, newest first"
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        getRowLabel={(row) => displayName(row)}
        getRowState={(row) => (row.status === "received" ? "attention" : "idle")}
        // No getRowHref: there is no /admin/new-tutor-apps/<id> route, and
        // linking the first cell at a 404 is worse than not linking it.
        multiSort={sort}
        basePath={BASE_PATH}
        query={query}
        total={total}
        pageState={page}
        error={loadError}
        empty={{
          title: view ? "No tutor applications match this filter" : "No tutor applications yet",
          detail: view
            ? "Clear the filter above to see every application."
            : "Applications appear here as soon as somebody submits the form on /join-as-tutor.",
        }}
      />
    </AdminShell>
  );
}
