import type { ReactNode } from "react";

import { prisma } from "@/lib/db";

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader } from "../_components/AdminPrimitives";
import { can, canSeeContactDetails, isMissingTableError, requireCapability } from "../_lib/access";
import { maskEmail, maskPhone } from "../_lib/masking";
import { MetricRail } from "../_ui/page-shell";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { parseMultiSort, toPrismaOrderBy } from "../_ui/ledger-state";
import { PersonChip, Ref, StatusDot, Timestamp, type DotTone, type SpineState } from "../_ui/marks";
import { RevealField } from "../_ui/RevealField";
import { CreateLoginForm } from "./CreateLoginForm";
import { ReviewButtons } from "./ReviewButtons";

export const dynamic = "force-dynamic";
export const metadata = { title: "Tutor applications | IB Gram Admin" };

const BASE_PATH = "/admin/tutor-applications";

/**
 * SECURITY: these keys go straight into `orderBy: { [key]: dir }`, so the
 * allow-list IS the boundary — `parseMultiSort` drops anything not named here.
 * All three are real scalar columns on Tutor. The review state is NOT sortable:
 * it is derived from `approved` and `status` together, so an `orderBy` on it
 * would 500 rather than silently do nothing.
 */
const SORTABLE_KEYS = ["displayName", "experienceYears", "updatedAt"] as const;

/** A self-service submission: a Tutor row that has a login behind it. */
const SUBMITTED_WHERE = { deletedAt: null, userId: { not: null } } as const;
/** A legacy catalog tutor: a live profile with no login to edit it. */
const NO_LOGIN_WHERE = { deletedAt: null, userId: null } as const;

/**
 * The caps the API route used, kept as they were.
 *
 * This view is deliberately unpaged — two tables on one page cannot share one
 * `?page=`, and both sets are small — so the rail's figures come from `count()`
 * across every row rather than from these arrays. Past the cap the table is
 * short and the rail still tells the truth.
 */
const SUBMITTED_TAKE = 300;
const NO_LOGIN_TAKE = 500;

/** Exactly the fields the submitted-profiles `select` returns. */
type Submitted = {
  id: string;
  displayName: string;
  headline: string | null;
  bio: string | null;
  about: string | null;
  experienceYears: number | null;
  phone: string | null;
  email: string | null;
  status: string;
  approved: boolean;
  updatedAt: Date;
  owner: { id: string; email: string; subjects: string[] } | null;
};

/** Exactly the fields the catalog `select` returns. */
type Catalog = {
  id: string;
  displayName: string;
  slug: string;
  email: string | null;
  status: string;
  approved: boolean;
};

/** Both tables are Tutor rows, so one shape covers the review state of either. */
type Reviewable = { approved: boolean; status: string };

/**
 * The three states a reviewer acts on, read off BOTH columns the way the old
 * badge was: `archived` is a rejection whatever `approved` says, `approved` is
 * live, and anything else is still waiting. A tone map keyed on `status` alone
 * would have called an unapproved row with status "active" live.
 */
function reviewState(row: Reviewable): { tone: DotTone; label: string } {
  if (row.status === "archived") return { tone: "danger", label: "Rejected" };
  if (row.approved) return { tone: "ok", label: "Approved" };
  return { tone: "warn", label: "Awaiting review" };
}

/** The 3px spine: a row still needing a decision is the one worth finding. */
function rowSpine(row: Reviewable): SpineState {
  if (row.status === "archived") return "danger";
  if (!row.approved) return "attention";
  return "idle";
}

/**
 * A contact detail, built for who is looking.
 *
 * An owner or lead reads it directly — see `canSeeContactDetails`. Everyone
 * else gets the masked value plus a reveal control, which is where the written
 * reason, the daily cap and /admin/logs/reveals do their work.
 *
 * Decided HERE, on the server, which is the whole reason this page is no longer
 * a client component. The masked string used to be assembled in the browser
 * from the raw address, so the real value shipped in the JSON payload and was
 * one network-panel click away for anybody who could open the page — a mask
 * that leaves the reveal log saying nobody looked. Now the raw value never
 * leaves the server unless `showContact` is true.
 *
 * Both tables are Tutor rows, so `subjectType="tutor"` with the row's own id is
 * a pair the server's REVEALABLE allow-list accepts for phone and email alike.
 * An invented subject ("application", "signup") would render a button the
 * server refuses every single time.
 */
function contactNode(
  value: string | null,
  field: "phone" | "email",
  tutorId: string,
  showContact: boolean,
  label: string,
): ReactNode {
  if (!value) return "—";
  if (showContact) return value;
  return (
    <RevealField
      masked={field === "email" ? maskEmail(value) : maskPhone(value)}
      subjectType="tutor"
      subjectId={tutorId}
      field={field}
      label={label}
    />
  );
}

function submittedColumns(showContact: boolean, mayReview: boolean): Array<LedgerColumn<Submitted>> {
  const columns: Array<LedgerColumn<Submitted>> = [
    {
      key: "displayName",
      header: "Tutor",
      width: "16rem",
      primary: true,
      sortable: true,
      cell: (row) => <PersonChip name={row.displayName} detail={row.headline ?? undefined} />,
    },
    {
      key: "email",
      header: "Email",
      width: "14rem",
      // `email` on the Tutor row, falling back to the login address, exactly as
      // the API route resolved it. The reveal still names the Tutor id, which
      // is the record the allow-list reads the column off.
      cell: (row) =>
        contactNode(row.email ?? row.owner?.email ?? null, "email", row.id, showContact, `${row.displayName}'s email`),
    },
    {
      key: "phone",
      header: "Phone",
      width: "11rem",
      hideOnMobile: true,
      cell: (row) => contactNode(row.phone, "phone", row.id, showContact, `${row.displayName}'s phone number`),
    },
    {
      key: "experienceYears",
      header: "Experience",
      width: "7.5rem",
      align: "right",
      sortable: true,
      hideOnMobile: true,
      cell: (row) => (row.experienceYears == null ? "—" : `${row.experienceYears} yrs`),
    },
    {
      key: "subjects",
      header: "Subjects",
      width: "13rem",
      hideOnMobile: true,
      cell: (row) => {
        const subjects = row.owner?.subjects ?? [];
        return subjects.length > 0 ? subjects.join(", ") : "—";
      },
    },
    {
      key: "profile",
      header: "What they wrote",
      width: "10rem",
      // Kept on the row rather than behind a click: this prose IS the evidence
      // an approve or a reject rests on. `width` caps it so one tutor's essay
      // cannot push the Review buttons off the right of the table.
      hideOnMobile: true,
      cell: (row) => {
        if (!row.bio && !row.about) return "—";
        return (
          <span className="block">
            {row.bio && <span className="block">{row.bio}</span>}
            {row.about && (
              <span
                className="mt-1 block whitespace-pre-wrap text-[length:var(--ac-text-xs)]"
                style={{ color: "var(--ac-ink-2)" }}
              >
                {row.about}
              </span>
            )}
          </span>
        );
      },
    },
    {
      key: "status",
      header: "Status",
      width: "10rem",
      cell: (row) => {
        const state = reviewState(row);
        return <StatusDot tone={state.tone} label={state.label} />;
      },
    },
    {
      key: "updatedAt",
      header: "Updated",
      width: "7.5rem",
      sortable: true,
      cell: (row) => <Timestamp value={row.updatedAt} />,
    },
  ];

  // The PATCH behind these buttons holds `tutors.verify`, not the `tutors.edit`
  // that gets you onto this page, and answers 404 without it. A reviewer who
  // cannot decide gets no control rather than two that always refuse.
  if (mayReview) {
    columns.push({
      key: "review",
      header: "Review",
      width: "11rem",
      cell: (row) => (
        <ReviewButtons
          tutorId={row.id}
          name={row.displayName}
          approved={row.approved}
          status={row.status}
        />
      ),
    });
  }

  return columns;
}

function catalogColumns(showContact: boolean, mayCreateLogin: boolean): Array<LedgerColumn<Catalog>> {
  const columns: Array<LedgerColumn<Catalog>> = [
    {
      key: "displayName",
      header: "Tutor",
      width: "16rem",
      primary: true,
      cell: (row) => <PersonChip name={row.displayName} />,
    },
    { key: "slug", header: "Slug", hideOnMobile: true, cell: (row) => <Ref value={row.slug} /> },
    {
      key: "email",
      header: "Email on file",
      width: "14rem",
      cell: (row) => contactNode(row.email, "email", row.id, showContact, `${row.displayName}'s email`),
    },
    {
      key: "status",
      header: "Status",
      width: "10rem",
      cell: (row) => {
        const state = reviewState(row);
        return <StatusDot tone={state.tone} label={state.label} />;
      },
    },
  ];

  // Minting a login holds `access.manage` and is reason-gated on top. Same rule
  // as the Review column: no control rather than one the server refuses.
  if (mayCreateLogin) {
    columns.push({
      key: "login",
      header: "Create login",
      width: "20rem",
      cell: (row) => (
        <CreateLoginForm
          tutorId={row.id}
          name={row.displayName}
          // Prefilled only for a viewer who may already read the address.
          // Prefilling for everybody else would put the real email back in the
          // page source, which is the whole thing the mask beside it prevents.
          prefillEmail={showContact ? (row.email ?? "") : ""}
        />
      ),
    });
  }

  return columns;
}

export default async function AdminTutorApplicationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // THE GATE IS THE FIRST STATEMENT.
  //
  // This page was a client shell whose data came from a gated API, so an
  // under-privileged viewer saw an empty frame rather than records — but an
  // empty frame titled "Tutor applications" still leaks that the queue exists,
  // and the Approve controls it rendered were a lie to anyone who could not use
  // them. requireCapability calls notFound(), so refusal looks like a missing
  // route and nothing — not a query, not a count — runs above it.
  await requireCapability("tutors.edit");
  const query = await searchParams;

  const sort = parseMultiSort(query, SORTABLE_KEYS);
  // Unapproved first, then most recently touched: the queue order. Not
  // `createdAt`, because a tutor editing a rejected profile is asking for
  // another look and that edit is what moves them back up the list.
  const orderBy =
    sort.length > 0 ? toPrismaOrderBy(sort) : [{ approved: "asc" as const }, { updatedAt: "desc" as const }];

  let submitted: Submitted[] = [];
  let catalog: Catalog[] = [];
  let counts = { awaiting: 0, approved: 0, rejected: 0, needsLogin: 0 };
  let loadError: string | null = null;

  try {
    const [found, withoutLogin, awaiting, approved, rejected, needsLogin] = await Promise.all([
      prisma.tutor.findMany({
        where: SUBMITTED_WHERE,
        orderBy,
        take: SUBMITTED_TAKE,
        // Never a blanket select: the Tutor row carries a pile of CMS columns
        // this table has no use for, and `owner` is a User row with a
        // passwordHash on it.
        select: {
          id: true,
          displayName: true,
          headline: true,
          bio: true,
          about: true,
          experienceYears: true,
          phone: true,
          email: true,
          status: true,
          approved: true,
          updatedAt: true,
          owner: { select: { id: true, email: true, subjects: true } },
        },
      }),
      prisma.tutor.findMany({
        where: NO_LOGIN_WHERE,
        orderBy: { displayName: "asc" },
        take: NO_LOGIN_TAKE,
        select: { id: true, displayName: true, slug: true, email: true, status: true, approved: true },
      }),
      // The rail counts every row, not the page: four counts across the two
      // sets, because a figure derived from a capped array is wrong the moment
      // there is a 301st submission. The three submitted-profile branches
      // partition that set exactly, so their sum is every submission.
      prisma.tutor.count({ where: { ...SUBMITTED_WHERE, status: { not: "archived" }, approved: false } }),
      prisma.tutor.count({ where: { ...SUBMITTED_WHERE, status: { not: "archived" }, approved: true } }),
      prisma.tutor.count({ where: { ...SUBMITTED_WHERE, status: "archived" } }),
      prisma.tutor.count({ where: NO_LOGIN_WHERE }),
    ]);
    submitted = found;
    catalog = withoutLogin;
    counts = { awaiting, approved, rejected, needsLogin };
  } catch (error) {
    // isMissingTableError is matched by CODE (P2021/42P01) and means only "not
    // migrated here" — every other failure keeps its own message. A swallowed
    // failure used to leave two empty tables, which reads as "nobody has
    // applied" — the one wrong answer this queue must never give.
    loadError = isMissingTableError(error)
      ? "The tutor tables are not available on this environment yet."
      : error instanceof Error
        ? error.message
        : "Could not load tutor applications.";
  }

  const [showContact, mayReview, mayCreateLogin] = await Promise.all([
    canSeeContactDetails(),
    // Non-throwing checks, because these decide whether a CONTROL renders.
    can("tutors.verify"),
    can("access.manage"),
  ]);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Tutors"
        title="Tutor applications"
        description="Tutor profiles submitted from a tutor's own dashboard, waiting on an approve or a reject before they go public. Below them sits the legacy catalog: tutors with a live profile but no login yet, who need one minted before they can edit anything themselves."
      />

      <MetricRail
        metrics={[
          { label: "All submissions", value: counts.awaiting + counts.approved + counts.rejected },
          { label: "Awaiting review", value: counts.awaiting },
          { label: "Approved", value: counts.approved },
          { label: "Rejected", value: counts.rejected },
          // The second table's row count. This page carries no filter, so there
          // is no "Matching filter" figure to end on — these five are the whole
          // set, counted across every row.
          { label: "Needs a login", value: counts.needsLogin },
        ]}
      />

      {/* Two tables, because they are two different sets with two different
          actions: a submission to decide on, and a catalog profile with nobody
          able to edit it. Each heading sits in its own table's toolbar rather
          than in a Section between the rail and the tables. */}
      <Ledger
        caption="Tutor profiles submitted for review, with the approve and reject controls"
        className="mb-6"
        columns={submittedColumns(showContact, mayReview)}
        rows={submitted}
        getRowKey={(row) => row.id}
        getRowLabel={(row) => row.displayName}
        getRowState={rowSpine}
        // Deliberately NO getRowHref, though /admin/tutors/<id> exists: with a
        // row link present, LedgerKeyboard's Enter handler calls
        // preventDefault() and clicks that link, so Enter on a focused Approve
        // button would navigate instead of approving. Rows that carry their own
        // controls do not get a row link.
        multiSort={sort}
        basePath={BASE_PATH}
        query={query}
        // No `total`/`pageState`: deliberately unpaged, so the Ledger renders no
        // pager rather than one claiming a page count it cannot know.
        error={loadError}
        toolbar={<h2 className="ac-section">Submitted tutor profiles</h2>}
        empty={{
          title: "No tutor profiles submitted yet",
          detail: "A row appears here once a tutor saves their own profile from the tutor dashboard.",
        }}
      />

      <Ledger
        caption="Catalog tutors with no login, and the controls to create one"
        columns={catalogColumns(showContact, mayCreateLogin)}
        rows={catalog}
        getRowKey={(row) => row.id}
        getRowLabel={(row) => row.displayName}
        getRowState={rowSpine}
        error={loadError}
        toolbar={
          <div className="min-w-0">
            <h2 className="ac-section">Existing tutors without a login</h2>
            <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
              An email plus an initial password mints a login. They can then sign in and edit their own profile, and it
              goes live immediately.
            </p>
          </div>
        }
        empty={{
          title: "Every catalog tutor has a login",
          detail: "A row appears here only when a tutor exists in the catalog with no account attached to it.",
        }}
      />
    </AdminShell>
  );
}
