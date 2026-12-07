import { prisma } from "@/lib/db";

import { AdminShell } from "../_components/AdminShell";
import { AdminButtonLink, AdminPageHeader, adminFilterHref } from "../_components/AdminPrimitives";
import { DeleteAccountButton } from "../_components/DeleteAccountButton";
import { StatusSelect } from "../_components/StatusSelect";
import { can, canSeeContactDetails, isMissingTableError, requireCapability } from "../_lib/access";
import { maskEmail, maskPhone } from "../_lib/masking";
import { contactWindowNow } from "@/lib/student/contact-window";
import { MetricRail } from "../_ui/page-shell";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { offsetFor, parseMultiSort, parsePage, toPrismaOrderBy } from "../_ui/ledger-state";
import { PersonChip, StatusDot, Timestamp, type DotTone } from "../_ui/marks";
import { RevealField } from "../_ui/RevealField";

export const dynamic = "force-dynamic";
export const metadata = { title: "Student signups | IB Gram Admin" };

const BASE_PATH = "/admin/student-signups";

/**
 * SECURITY: these keys reach `orderBy: { [key]: dir }`, so the allow-list IS
 * the boundary — `parseMultiSort` drops anything not named here.
 *
 * Only User columns are listed. Status, curriculum, grade and city live on the
 * StudentProfile relation, which needs a nested `orderBy` that
 * `toPrismaOrderBy` cannot express; marking those columns sortable would render
 * a header that silently does nothing. The filter above the table is how you
 * narrow by status instead.
 */
const SORTABLE_KEYS = ["createdAt", "lastLoginAt"] as const;

/** Exactly the fields `select` below returns. */
type Row = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
  createdAt: Date;
  lastLoginAt: Date | null;
  studentProfile: {
    id: string;
    phone: string;
    contactFrom: string | null;
    contactUntil: string | null;
    contactTimezone: string | null;
    parentName: string | null;
    curriculum: string;
    grade: string;
    school: string | null;
    subjects: string[];
    city: string;
    status: string;
  } | null;
  _count: { demosAsStudent: number };
};

/**
 * The five buckets this page works in, and the only values `?status=` may hold.
 *
 * `none` is not a StudentProfile status: it is an account that signed up and
 * never filled the form in, which the card list this replaces showed as its
 * fifth tile. It lives in the same map so a crafted `?status=` passes exactly
 * one `Object.hasOwn` gate, and so the bucket gets a tone and a label without a
 * second lookup table to keep in step.
 */
const STATUS_TONE: Record<string, DotTone> = {
  new: "warn",
  contacted: "info",
  matched: "ok",
  closed: "idle",
  none: "warn",
};

const STATUS_LABEL: Record<string, string> = {
  new: "New",
  contacted: "Contacted",
  matched: "Matched",
  closed: "Closed",
  none: "No profile yet",
};

/** The statuses the PATCH endpoint accepts — kept in step with its zod enum. */
const PIPELINE = ["new", "contacted", "matched", "closed"] as const;

/** `Object.hasOwn`, never a bare lookup: the key arrives from the query string
 *  or the database, and `STATUS_TONE["__proto__"]` is truthy. */
function statusTone(value: string): DotTone {
  return Object.hasOwn(STATUS_TONE, value) ? STATUS_TONE[value]! : "idle";
}

function statusLabel(value: string): string {
  if (!value) return "Not set";
  return Object.hasOwn(STATUS_LABEL, value) ? STATUS_LABEL[value]! : value;
}

/**
 * One name per row, used by the primary cell AND by getRowLabel.
 *
 * The last resort is the MASKED address, never the real one. This string is
 * also the row's accessible name and the mobile card's heading, so a raw
 * address here would print a contact detail for every viewer, with no reveal
 * logged — beside an Email column that masks the very same value.
 */
function displayName(row: Row): string {
  const name = [row.firstName, row.lastName].filter(Boolean).join(" ").trim();
  return name || maskEmail(row.email) || "Unnamed student";
}

/**
 * What counts as a student signup, and how the one filter narrows it.
 *
 * Filtering happens here rather than over an array: the card list loaded 500
 * rows and then called `.filter()` for the view and again for each tile, so
 * every count was "out of the first 500" and silently wrong past that.
 */
function whereFor(status: string | null) {
  const base = { accountType: "student", deletedAt: null };
  if (!status) return base;
  if (status === "none") return { ...base, studentProfile: { is: null } };
  return { ...base, studentProfile: { is: { status } } };
}

/**
 * Columns, built for who is looking.
 *
 * An owner or lead reads contact details directly — see `canSeeContactDetails`.
 * Everyone else gets the masked value plus a reveal control, which is where the
 * written reason, the daily cap and /admin/logs/reveals do their work. Built per
 * viewer rather than masked in CSS, so the masked string is all that ever
 * reaches the browser and the real value is not in the page source for anybody
 * who opens dev tools. This page previously printed both raw, as live `mailto:`,
 * `tel:` and wa.me links, so every read left no trace at all.
 *
 * The two reveal subjects are the ones the server allow-list knows: an email
 * belongs to the User row, a phone to the StudentProfile row. Passing the user
 * id for a phone would resolve against `studentProfile` and always answer "that
 * record no longer exists".
 */
function buildColumns(showContact: boolean, actions: boolean): Array<LedgerColumn<Row>> {
  const columns: Array<LedgerColumn<Row>> = [
    {
      key: "name",
      header: "Student",
      width: "16rem",
      primary: true,
      cell: (row) => (
        <PersonChip
          name={displayName(row)}
          detail={row.studentProfile?.city || undefined}
          photoUrl={row.avatarUrl}
        />
      ),
    },
    {
      key: "email",
      header: "Email",
      width: "14rem",
      cell: (row) => {
        if (!row.email) return "—";
        if (showContact) return row.email;
        return (
          <RevealField
            masked={maskEmail(row.email)}
            subjectType="user"
            subjectId={row.id}
            field="email"
            label={`${displayName(row)}'s email`}
          />
        );
      },
    },
    {
      key: "phone",
      header: "Phone",
      width: "11rem",
      hideOnMobile: true,
      cell: (row) => {
        const profile = row.studentProfile;
        if (!profile?.phone) return "—";
        /**
         * The family's calling window, beside the number it governs.
         *
         * A family can say "don't call before 4pm" on their account, and until
         * this line no screen an operator dials from showed it — a preference
         * stored and honoured nowhere. Worked out in the FAMILY's zone, so a
         * window set in Dubai is not read as IST.
         */
        const advice = contactWindowNow(profile, new Date());
        const number = showContact ? (
          profile.phone
        ) : (
          <RevealField
            masked={maskPhone(profile.phone)}
            subjectType="student"
            subjectId={profile.id}
            field="phone"
            label={`${displayName(row)}'s phone number`}
          />
        );
        if (!advice) return number;
        return (
          <div className="min-w-0">
            {number}
            <p
              className="mt-1 text-[length:var(--ac-text-xs)]"
              style={{ color: advice.open ? "var(--ac-ink-3)" : "var(--ac-warn)" }}
            >
              {advice.open ? "OK to call now. " : "Do not call now. "}
              {advice.sentence}
            </p>
          </div>
        );
      },
    },
    {
      key: "parentName",
      header: "Parent / guardian",
      width: "12rem",
      hideOnMobile: true,
      // No reveal control: `parentName` is not an allow-listed reveal field, so
      // a RevealField here would be a button the server always refuses.
      cell: (row) => row.studentProfile?.parentName || "—",
    },
    {
      key: "curriculum",
      header: "Curriculum",
      width: "8.5rem",
      hideOnMobile: true,
      cell: (row) => row.studentProfile?.curriculum || "—",
    },
    {
      key: "grade",
      header: "Grade / year",
      width: "11rem",
      hideOnMobile: true,
      cell: (row) => row.studentProfile?.grade || "—",
    },
    {
      key: "school",
      header: "School",
      width: "12rem",
      hideOnMobile: true,
      cell: (row) => row.studentProfile?.school || "—",
    },
    {
      key: "subjects",
      header: "Subjects",
      width: "13rem",
      hideOnMobile: true,
      // Capped, because a student who ticked nine subjects would otherwise push
      // every column after this one off the screen.
      cell: (row) => {
        const subjects = row.studentProfile?.subjects ?? [];
        return subjects.length > 0 ? subjects.join(", ") : "—";
      },
    },
    {
      key: "demos",
      header: "Demos",
      width: "6rem",
      align: "right",
      cell: (row) => row._count.demosAsStudent,
    },
    {
      key: "status",
      header: "Status",
      width: "10rem",
      cell: (row) => {
        const value = row.studentProfile?.status ?? "none";
        return <StatusDot tone={statusTone(value)} label={statusLabel(value)} />;
      },
    },
    {
      key: "createdAt",
      header: "Signed up",
      width: "7.5rem",
      sortable: true,
      cell: (row) => <Timestamp value={row.createdAt} />,
    },
    {
      key: "lastLoginAt",
      header: "Last login",
      width: "7.5rem",
      sortable: true,
      hideOnMobile: true,
      cell: (row) => <Timestamp value={row.lastLoginAt} />,
    },
  ];

  if (!actions) return columns;

  columns.push({
    key: "actions",
    header: "Actions",
    width: "9rem",
    cell: (row) => (
      <span className="flex flex-wrap items-center gap-2">
        {/* The select is only rendered against a profile: the PATCH endpoint
            updates a StudentProfile by id, and there is nothing to move through
            the pipeline until the student has filled the form in. */}
        {row.studentProfile && (
          <StatusSelect
            endpoint={`/admin/api/student-signups/${row.studentProfile.id}/`}
            status={row.studentProfile.status}
            options={PIPELINE}
          />
        )}
        <DeleteAccountButton userId={row.id} name={displayName(row)} isTutor={false} />
      </span>
    ),
  });

  return columns;
}

export default async function AdminStudentSignupsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  /**
   * Gated, at last.
   *
   * This page enforced nothing beyond "is signed in". `AdminShell` calls
   * `requireAdminSession`, which authenticates and redirects — it reads no
   * capability — and it is a CHILD of the returned JSX, so every query on the
   * page had already run by the time it rendered. An under-privileged staff
   * member who typed the URL got the full page; the rail hiding the link was
   * the only thing standing in the way, and hiding is a courtesy, never the
   * boundary.
   *
   * It is the first statement here, above every query and every branch, and it
   * calls notFound() so a refusal looks like a missing route.
   */
  await requireCapability("people.view");
  const query = await searchParams;

  // Validated against the page's own bucket map, so a crafted `?status=` cannot
  // reach the `where` with a value this table never published.
  const status =
    typeof query.status === "string" && Object.hasOwn(STATUS_TONE, query.status) ? query.status : null;
  const where = whereFor(status);

  const sort = parseMultiSort(query, SORTABLE_KEYS);
  const page = parsePage(query);
  const orderBy = sort.length > 0 ? toPrismaOrderBy(sort) : [{ createdAt: "desc" as const }];

  let rows: Row[] = [];
  let total = 0;
  let allCount = 0;
  let noProfileCount = 0;
  let counts: Array<{ status: string; count: number }> = [];
  let loadError: string | null = null;

  try {
    const [found, matching, everyone, withoutProfile, grouped] = await Promise.all([
      prisma.user.findMany({
        where,
        orderBy,
        skip: offsetFor(page),
        take: page.pageSize,
        // Never a blanket select — on this model that would ship passwordHash —
        // and never `studentProfile: true`, which ships the whole profile row.
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          avatarUrl: true,
          createdAt: true,
          lastLoginAt: true,
          studentProfile: {
            select: {
              id: true,
              phone: true,
              contactFrom: true,
              contactUntil: true,
              contactTimezone: true,
              parentName: true,
              curriculum: true,
              grade: true,
              school: true,
              subjects: true,
              city: true,
              status: true,
            },
          },
          _count: { select: { demosAsStudent: true } },
        },
      }),
      // A separate count, not `rows.length`: with a page size of 50 the latter
      // is 50 however many match, and every "N matching" downstream is wrong.
      prisma.user.count({ where }),
      // "All signups" is its own count rather than the sum of the groups below,
      // because an account with no profile belongs to no group and would
      // otherwise vanish from the total.
      prisma.user.count({ where: whereFor(null) }),
      prisma.user.count({ where: whereFor("none") }),
      // Rail counts come from the database across every row, not from `rows`.
      // Scoped through the relation so a profile whose account was deleted or
      // is not a student cannot inflate a tile the list would never show.
      prisma.studentProfile.groupBy({
        by: ["status"],
        where: { user: { accountType: "student", deletedAt: null } },
        _count: { _all: true },
      }),
    ]);
    rows = found as Row[];
    total = matching;
    allCount = everyone;
    noProfileCount = withoutProfile;
    counts = grouped.map((entry) => ({ status: entry.status, count: entry._count._all }));
  } catch (error) {
    // Matched by CODE (P2021/42P01), never by message text: it means only "this
    // environment has not been migrated", and every other failure keeps the
    // message that explains it.
    loadError = isMissingTableError(error)
      ? "The student tables are not available on this environment yet. Run `npm run db:push` (or deploy) to create them."
      : error instanceof Error
        ? error.message
        : "Could not load student signups.";
  }

  const [showContact, mayEdit, mayDelete] = await Promise.all([
    canSeeContactDetails(),
    // Non-throwing checks, because these decide whether a CONTROL renders. The
    // server holds `students.edit` on the status PATCH and `access.manage` on
    // the account delete, so rendering either to somebody without it offers a
    // button that answers 404 — on a hard delete with no backup, worth hiding.
    can("students.edit"),
    can("access.manage"),
  ]);
  const columns = buildColumns(showContact, mayEdit || mayDelete);

  const byStatus = (value: string) => counts.find((entry) => entry.status === value)?.count ?? 0;
  // Clicking the active metric clears the filter, and changing the filter drops
  // ?page/?sort — staying on page 7 of a different result set is a bug.
  const filterHref = (value: string) =>
    adminFilterHref(BASE_PATH, { status: status ?? undefined }, "status", value);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="People"
        title="Student signups"
        description="Students and parents who signed up on the website, with the profile they filled in afterwards. Click a figure to narrow the table, and move each student through the pipeline as you match them with a tutor."
        actions={<AdminButtonLink href="/admin/accounts">Add student account</AdminButtonLink>}
      />

      <MetricRail
        metrics={[
          { label: "All signups", value: allCount, href: BASE_PATH, active: !status },
          { label: "New", value: byStatus("new"), href: filterHref("new"), active: status === "new" },
          {
            label: "Contacted",
            value: byStatus("contacted"),
            href: filterHref("contacted"),
            active: status === "contacted",
          },
          {
            label: "Matched",
            value: byStatus("matched"),
            href: filterHref("matched"),
            active: status === "matched",
          },
          {
            label: "No profile yet",
            value: noProfileCount,
            href: filterHref("none"),
            active: status === "none",
          },
          { label: "Matching filter", value: total },
        ]}
      />

      <Ledger
        caption="Student signups, newest first — name, contact details, profile, demos and pipeline status"
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        getRowLabel={(row) => displayName(row)}
        // Awaiting someone: a brand-new signup, or an account that never
        // completed its profile. Deleted accounts are excluded by the `where`,
        // so no row here is ever in the "danger" state.
        getRowState={(row) =>
          !row.studentProfile || row.studentProfile.status === "new" ? "attention" : "idle"
        }
        // The whole 360° record, which is where goals, learning modes, families,
        // demos, payments and threads live. `loadStudent360` accepts either the
        // profile id or the account id, so this link resolves for a signup that
        // has no profile row yet too.
        getRowHref={(row) => `/admin/students/${row.id}`}
        multiSort={sort}
        basePath={BASE_PATH}
        query={query}
        total={total}
        pageState={page}
        // The Ledger short-circuits to its own role="alert" block, which keeps
        // the rail above it visible rather than replacing the whole page.
        error={loadError}
        empty={{
          title: status ? "No student signups match this filter" : "No student signups yet",
          detail: status
            ? "Clear the filter above to see every signup."
            : "Students appear here once somebody creates an account on /signup.",
        }}
      />
    </AdminShell>
  );
}
