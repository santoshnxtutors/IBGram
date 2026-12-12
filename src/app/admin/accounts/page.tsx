import { randomInt } from "node:crypto";

import { prisma } from "@/lib/db";

import { AdminShell } from "../_components/AdminShell";
import { AdminButtonLink, AdminPageHeader, adminFilterHref } from "../_components/AdminPrimitives";
import {
  canSeeContactDetails,
  isMissingTableError,
  isUnmigratedSchemaError,
  requireCapability,
} from "../_lib/access";
import { maskEmail } from "../_lib/masking";
import { MetricRail } from "../_ui/page-shell";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { NEWEST_FIRST, finishPage, parseMultiSort, parsePage, planPage, toPrismaOrderBy } from "../_ui/ledger-state";
import { Ref, StatusDot, Timestamp, TrackMeter, type DotTone } from "../_ui/marks";
import { RevealField } from "../_ui/RevealField";
import { AccountsClient, type Person } from "./AccountsClient";
import { AssignClient, type AssignTutorOption } from "./AssignClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "Accounts | IB Gram Admin" };

const BASE_PATH = "/admin/accounts";

/** The two public account types. Staff and admin logins carry a null type. */
const ACCOUNT_TYPES = ["student", "tutor"];

/**
 * SECURITY: these keys go straight into `orderBy: { [key]: dir }`, so the
 * allow-list IS the security boundary. Every one is a real scalar column on
 * User — `name` is assembled from two columns and `email` is masked, so
 * neither is sortable.
 */
const SORTABLE_KEYS = ["accountType", "lastLoginAt", "createdAt"] as const;

/** Exactly the fields `select` below returns — a User row also carries a passwordHash. */
type Row = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  accountType: string | null;
  lastLoginAt: Date | null;
  createdAt: Date;
};

/** The pairing dropdowns need a name and an id, and nothing else off the row. */
type PickRow = Pick<Row, "id" | "email" | "firstName" | "lastName" | "accountType">;

/**
 * One active assignment, as the page renders it.
 *
 * `ratePerSession` is a STRING: Prisma hands back a `Decimal`, which loses
 * precision the moment anything calls `Number()` on it and cannot cross the
 * server/client boundary at all. Converted once, at the loader.
 */
type AssignmentRow = {
  id: string;
  tutorName: string | null;
  subject: string | null;
  sessionsTotal: number;
  sessionsUsed: number;
  /** Finance (`money.rates`): both absent for a viewer without it. */
  ratePerSession?: string;
  currency?: string;
  startsAt: Date;
  expiresAt: Date | null;
  assignedById: string | null;
  assignedByName: string | null;
  assignedAt: Date | null;
  assignmentNote: string | null;
};

/** Azure for a learner, green for a tutor — the two tones the old badge used. */
const TYPE_TONE: Record<string, DotTone> = {
  student: "info",
  tutor: "ok",
};

const TYPE_LABEL: Record<string, string> = {
  student: "Student",
  tutor: "Tutor",
};

/** `Object.hasOwn`, never a bare lookup: `value` arrives from the query string,
 *  and `TYPE_TONE["__proto__"]` is truthy. */
function typeTone(value: string): DotTone {
  return Object.hasOwn(TYPE_TONE, value) ? TYPE_TONE[value]! : "idle";
}

function typeLabel(value: string): string {
  if (!value) return "Not set";
  return Object.hasOwn(TYPE_LABEL, value) ? TYPE_LABEL[value]! : value;
}

/**
 * A name that is not a contact detail.
 *
 * The old row fell back to the raw email address whenever a login had no first
 * name, which printed the address in full on a page `people.view` alone can
 * read — below the `pii.reveal` bar everything else here respects. The local
 * part identifies the account just as uniquely (email is unique on User) and
 * the whole address stays behind the reveal in the Email column.
 */
function displayName(row: Pick<Row, "firstName" | "lastName" | "email">): string {
  const name = [row.firstName, row.lastName].filter(Boolean).join(" ").trim();
  if (name) return name;
  const at = row.email.indexOf("@");
  if (at > 0) return row.email.slice(0, at);
  return row.email || "Unnamed account";
}

/**
 * Columns, built for who is looking.
 *
 * An owner or lead reads contact details directly — see `canSeeContactDetails`.
 * Everyone else gets the masked value plus a reveal control, which is where the
 * written reason, the daily cap and /admin/logs/reveals do their work. Built
 * per viewer rather than masked in CSS, so the masked string is all that ever
 * reaches the browser and the real value is not in the page source for anybody
 * who opens dev tools.
 *
 * The login email lives on the User row, which is the subject the server
 * allow-list in `_lib/reveal-actions.ts` accepts for the `email` field.
 */
function buildColumns(showContact: boolean): Array<LedgerColumn<Row>> {
  return [
    { key: "name", header: "Person", primary: true, cell: (row) => displayName(row) },
    {
      key: "email",
      header: "Login email",
      width: "20rem",
      cell: (row) => {
        if (!row.email) return "—";
        if (showContact) return row.email;
        return (
          <RevealField
            masked={maskEmail(row.email)}
            subjectType="user"
            subjectId={row.id}
            field="email"
            label={`${displayName(row)}'s login email`}
          />
        );
      },
    },
    {
      key: "accountType",
      header: "Type",
      width: "10rem",
      sortable: true,
      cell: (row) => <StatusDot tone={typeTone(row.accountType ?? "")} label={typeLabel(row.accountType ?? "")} />,
    },
    {
      key: "lastLoginAt",
      header: "Last signed in",
      width: "9rem",
      sortable: true,
      // "—" here is the fact the old row spelled out as "Not signed in yet",
      // and the row's attention spine says the same thing without a column.
      cell: (row) => <Timestamp value={row.lastLoginAt} />,
    },
    {
      key: "createdAt",
      header: "Added",
      width: "9rem",
      sortable: true,
      cell: (row) => <Timestamp value={row.createdAt} />,
    },
  ];
}

/**
 * Gated, at last.
 *
 * This page enforced nothing beyond "is signed in". `AdminShell` calls
 * `requireAdminSession`, which authenticates and redirects — it reads no
 * capability — and it is a CHILD of the returned JSX, so every query on the
 * page had already run by the time it rendered. An under-privileged staff
 * member who typed the URL got the full page; the rail hiding the link was the
 * only thing standing in the way, and hiding is a courtesy, never the boundary.
 *
 * What it was guarding: a thousand student and tutor rows with their email
 * addresses printed in full. The addresses are masked now too.
 *
 * The register of logins is a read, so `people.view` is the page's gate. Each
 * form on it is drawn only for somebody holding the capability its endpoint
 * enforces — creating a login posts to /admin/api/accounts (`access.manage`),
 * assigning and pairing to `students.edit` — so nobody is shown a form that is
 * certain to be refused, and the safer gate stays the one that decides.
 */
export default async function AdminAccountsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireCapability("people.view");
  const mayCreate = ctx.capabilities.has("access.manage");
  const mayAssign = ctx.capabilities.has("students.edit");
  // Package rates and tutor rates are finance: not read without it.
  const showRates = ctx.capabilities.has("money.rates");
  const query = await searchParams;

  // The student whose assignments are on screen. A cuid, so the length cap is
  // all the validation an id needs before it reaches a `where` as a value.
  const selectedStudentId =
    typeof query.student === "string" && query.student.length <= 40 ? query.student : "";

  // Validated against the tone map, so a crafted `?type=<anything>` cannot
  // reach the `where` and widen the set beyond the two public account types.
  const type =
    typeof query.type === "string" && Object.hasOwn(TYPE_TONE, query.type) ? query.type : null;
  const where = { deletedAt: null, accountType: type ?? { in: ACCOUNT_TYPES } };

  const sort = parseMultiSort(query, SORTABLE_KEYS);
  const page = parsePage(query);
  const orderBy = sort.length > 0 ? toPrismaOrderBy(sort) : [{ createdAt: "desc" as const }];
  // Past KEYSET_THRESHOLD rows the default order pages by cursor, never OFFSET.
  const plan = planPage(query, page, sort.length > 0 ? null : NEWEST_FIRST);
  let pageState = plan.page;

  let rows: Row[] = [];
  let total = 0;
  let counts: Array<{ accountType: string; count: number }> = [];
  let neverSignedIn = 0;
  let permanentChats = 0;
  let pickList: PickRow[] = [];
  let loadError: string | null = null;

  try {
    const [found, matching, grouped, dormant, chats, everyone] = await Promise.all([
      prisma.user.findMany({
        where: plan.where ? { AND: [where, plan.where] } : where,
        orderBy: plan.orderBy ?? orderBy,
        skip: plan.skip,
        take: plan.take,
        // Never a blanket select: a User row carries a passwordHash.
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          accountType: true,
          lastLoginAt: true,
          createdAt: true,
        },
      }),
      // A separate count, not `rows.length`: with a page size of 50 the latter
      // is 50 however many match, and every "N matching" downstream is wrong.
      prisma.user.count({ where }),
      // Counts for the rail come from the DB across ALL rows. The old page read
      // them off a `take: 1000` slice, so account 1,001 onwards never counted.
      prisma.user.groupBy({
        by: ["accountType"],
        where: { deletedAt: null, accountType: { in: ACCOUNT_TYPES } },
        _count: { _all: true },
      }),
      prisma.user.count({ where: { ...where, lastLoginAt: null } }),
      prisma.conversation.count({ where: { permanent: true } }),
      // The assign and pairing dropdowns need every name, not the page on
      // screen — so this is the page's one deliberately unpaged read. It was
      // the newest 1,000, which left every older student unassignable: the
      // dropdown could not show them and `?student=` resolved to nobody.
      // ponytail: every student and tutor in a <select>; swap for a
      // server-side search when accounts reach the tens of thousands.
      prisma.user.findMany({
        where: { deletedAt: null, accountType: { in: ACCOUNT_TYPES } },
        orderBy: { createdAt: "desc" },
        select: { id: true, email: true, firstName: true, lastName: true, accountType: true },
      }),
    ]);
    const shown = finishPage(plan, found, matching, (row) => row.createdAt);
    rows = shown.rows;
    pageState = shown.page;
    total = matching;
    counts = grouped.map((entry) => ({
      accountType: entry.accountType ?? "",
      count: entry._count._all,
    }));
    neverSignedIn = dormant;
    permanentChats = chats;
    pickList = everyone;
  } catch (error) {
    // isMissingTableError is matched by CODE (P2021/42P01) and means only "not
    // migrated here" — every other failure keeps its own message.
    loadError = isMissingTableError(error)
      ? "The account tables are not available on this environment yet."
      : error instanceof Error
        ? error.message
        : "Could not load accounts.";
  }

  const showContact = await canSeeContactDetails();
  const columns = buildColumns(showContact);

  /**
   * The assignment side of the page, read in its own try/catch.
   *
   * Separate from the block above on purpose: `TuitionPackage.assignedById`
   * and friends arrived in a later `db push` than the `User` table, so an
   * environment can have accounts and not yet have assignments. A single
   * catch would have hidden the whole page behind "accounts are unavailable"
   * because of a column — matched by CODE only (P2021/P2022/42P01/42703);
   * every other failure keeps throwing.
   */
  let tutorOptions: AssignTutorOption[] = [];
  let assignments: AssignmentRow[] = [];
  let activeAssignments = 0;
  let assignmentError: string | null = null;

  try {
    const [tutorRows, ratedIds, packageRows, activeCount] = await Promise.all([
      // The assign form's tutors — only for somebody who can assign.
      mayAssign
        ? prisma.tutor.findMany({
            where: { deletedAt: null },
            orderBy: { displayName: "asc" },
            take: 500,
            select: {
              id: true,
              userId: true,
              displayName: true,
              status: true,
              approved: true,
              hourlyRate: showRates,
              currency: showRates,
              email: true,
            },
          })
        : [],
      // Without money.rates, "has a rate at all" — a status, not an amount —
      // so the dropdown can still mark "no rate set" without reading one.
      mayAssign && !showRates
        ? prisma.tutor.findMany({ where: { deletedAt: null, hourlyRate: { not: null } }, select: { id: true } })
        : [],
      selectedStudentId
        ? prisma.tuitionPackage.findMany({
            where: { studentId: selectedStudentId, status: "active" },
            orderBy: { startsAt: "desc" },
            take: 50,
            select: {
              id: true,
              subject: true,
              sessionsTotal: true,
              sessionsUsed: true,
              ratePerSession: showRates,
              currency: showRates,
              startsAt: true,
              expiresAt: true,
              assignedById: true,
              assignedAt: true,
              assignmentNote: true,
              tutor: { select: { displayName: true } },
            },
          })
        : [],
      prisma.tuitionPackage.count({ where: { status: "active" } }),
    ]);

    const rated = new Set(ratedIds.map((row) => row.id));
    tutorOptions = tutorRows.map(({ hourlyRate, currency, ...row }) => ({
      id: row.id,
      userId: row.userId,
      name: row.displayName,
      status: row.status,
      approved: row.approved,
      ...(showRates
        ? {
            rated: hourlyRate != null,
            // Decimal -> string once, here. Never Number(): these are rupee figures.
            hourlyRate: hourlyRate == null ? null : hourlyRate.toString(),
            currency,
          }
        : { rated: rated.has(row.id) }),
      detail: showContact ? (row.email ?? "no email") : maskEmail(row.email ?? ""),
    }));

    // Who made each assignment. `assignedById` carries no foreign key (it can
    // hold the cutover owner's `env:` id), so the names are a second read
    // rather than a join.
    const actorIds = [...new Set(packageRows.map((row) => row.assignedById).filter(Boolean))] as string[];
    const actors = actorIds.length
      ? await prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, firstName: true, lastName: true, username: true },
        })
      : [];
    const actorName = new Map(
      actors.map((row) => [
        row.id,
        [row.firstName, row.lastName].filter(Boolean).join(" ").trim() || row.username,
      ]),
    );

    assignments = packageRows.map((row) => ({
      id: row.id,
      tutorName: row.tutor?.displayName ?? null,
      subject: row.subject,
      sessionsTotal: row.sessionsTotal,
      sessionsUsed: row.sessionsUsed,
      ...(showRates ? { ratePerSession: row.ratePerSession.toString(), currency: row.currency } : {}),
      startsAt: row.startsAt,
      expiresAt: row.expiresAt,
      assignedById: row.assignedById,
      assignedByName: row.assignedById ? (actorName.get(row.assignedById) ?? null) : null,
      assignedAt: row.assignedAt,
      assignmentNote: row.assignmentNote,
    }));
    activeAssignments = activeCount;
  } catch (error) {
    if (!isUnmigratedSchemaError(error)) throw error;
    assignmentError =
      "Assignments are not available on this environment yet — the package tables have not been migrated here.";
  }

  const now = new Date();

  // The dropdown label is built here, on the server, so a viewer without
  // `canSeeContactDetails` never receives the real address — an <option> cannot
  // hold a RevealField, and the option's VALUE is the user id either way, so
  // masking the label costs the pairing flow nothing.
  const toPerson = (row: PickRow): Person => ({
    id: row.id,
    name: displayName(row),
    detail: showContact ? row.email : maskEmail(row.email),
  });
  const students = pickList.filter((row) => row.accountType === "student").map(toPerson);
  const tutors = pickList.filter((row) => row.accountType === "tutor").map(toPerson);

  const byType = (value: string) => counts.find((entry) => entry.accountType === value)?.count ?? 0;
  const allCount = counts.reduce((sum, entry) => sum + entry.count, 0);
  // Clicking the active metric clears the filter, and changing the filter drops
  // ?page/?sort — staying on page 7 of a different result set is a bug.
  const filterHref = (value: string) =>
    adminFilterHref(BASE_PATH, { type: type ?? undefined }, "type", value);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="People"
        title="Accounts and assignments"
        description={`Assign a tutor to a student for a period — the subject, how many sessions, ${showRates ? "at what rate " : ""}and until when, with a note saying why. Logins are created and paired further down.`}
        actions={
          <div className="flex flex-wrap gap-2">
            <AdminButtonLink href="/admin/assignments">See all pairs</AdminButtonLink>
            {mayAssign && <AdminButtonLink href="#assign">Assign a tutor</AdminButtonLink>}
          </div>
        }
      />

      <MetricRail
        metrics={[
          { label: "All accounts", value: allCount, href: BASE_PATH, active: !type },
          {
            label: "Students",
            value: byType("student"),
            href: filterHref("student"),
            active: type === "student",
          },
          {
            label: "Tutors",
            value: byType("tutor"),
            href: filterHref("tutor"),
            active: type === "tutor",
          },
          // Scoped to the filter, like "Matching filter" below it: the question
          // is "of the accounts I am looking at, how many never got used".
          { label: "Never signed in", value: neverSignedIn },
          { label: "Active assignments", value: activeAssignments },
          { label: "Permanent chats", value: permanentChats },
          { label: "Matching filter", value: total },
        ]}
      />

      {/* The page's primary purpose, so it sits above the register of logins.
          Hidden only when the package tables are not migrated here — a form
          whose server action is certain to refuse is worse than the sentence
          saying why. */}
      {!mayAssign ? null : assignmentError === null ? (
        <AssignClient
          students={students}
          tutors={tutorOptions}
          studentId={selectedStudentId}
          assignedById={ctx.userId}
          today={now.toISOString().slice(0, 10)}
          nowIso={now.toISOString()}
          rates={showRates}
        />
      ) : (
        <p
          className="mt-6 rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)]"
          style={{ borderColor: "var(--ac-warn)", background: "var(--ac-warn-50)", color: "var(--ac-warn)" }}
        >
          Assignments unavailable — {assignmentError}
        </p>
      )}

      {assignmentError === null && selectedStudentId !== "" && (
        <CurrentAssignments
          studentName={students.find((person) => person.id === selectedStudentId)?.name ?? null}
          rows={assignments}
          now={now}
        />
      )}

      <Ledger
        caption="Student and tutor logins, newest first"
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        getRowLabel={(row) => displayName(row)}
        // An account nobody has used yet is the one waiting on somebody: either
        // the password never reached them, or they never tried it.
        getRowState={(row) => (row.lastLoginAt ? "idle" : "attention")}
        multiSort={sort}
        basePath={BASE_PATH}
        query={query}
        total={total}
        pageState={pageState}
        error={loadError}
        empty={{
          title: type ? `No ${type} accounts match this filter` : "No accounts yet",
          detail: type
            ? "Clear the filter above to see every login."
            : "Accounts appear here once you create one below, or once somebody signs up through /join-as-tutor or /signup.",
        }}
      />

      {/* Hidden while the load failed: a create form that the POST is certain to
          refuse is a worse answer than the Ledger's error, which says why. */}
      {loadError === null && (mayCreate || mayAssign) && (
        <AccountsClient
          students={students}
          tutors={tutors}
          mayCreate={mayCreate}
          mayPair={mayAssign}
          suggestedPassword={mayCreate ? suggestPassword() : ""}
        />
      )}
    </AdminShell>
  );
}

/**
 * What this student currently has: tutor, subject, sessions left, the period,
 * and who decided it.
 *
 * Every figure is a real column. An assignment made before `assignedById`
 * existed, or one a student bought themselves, has nobody to name — so it says
 * "bought by the student" rather than attributing it to whoever is looking.
 *
 * `now` is a parameter, not `new Date()` in here: a date computed during
 * render differs between the server pass and the client pass, and the repo has
 * already been bitten by exactly that.
 */
function CurrentAssignments({
  studentName,
  rows,
  now,
}: {
  studentName: string | null;
  rows: AssignmentRow[];
  now: Date;
}) {
  return (
    <section
      className="mt-6 rounded-[var(--ac-radius)] border p-4"
      style={{ background: "var(--ac-surface)", borderColor: "var(--ac-line)" }}
    >
      <h2 className="text-[length:var(--ac-text-lg)] font-semibold" style={{ color: "var(--ac-ink)" }}>
        {studentName ? `${studentName}'s current assignments` : "Current assignments"}
      </h2>

      {rows.length === 0 ? (
        <p className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          No active assignments. Nothing has been recorded for this student, which is not the same
          as their having had no lessons — an assignment made outside this page leaves no row here.
        </p>
      ) : (
        <ul className="mt-3 space-y-3">
          {rows.map((row) => {
            const left = Math.max(0, row.sessionsTotal - row.sessionsUsed);
            const expired = row.expiresAt !== null && row.expiresAt.getTime() < now.getTime();
            return (
              <li
                key={row.id}
                className="rounded-[var(--ac-radius-sm)] border p-3"
                style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                      {row.tutorName ?? "Tutor profile removed"}
                      {row.subject ? ` — ${row.subject}` : ""}
                    </p>
                    {row.ratePerSession !== undefined && (
                      <p className="mt-0.5 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                        {row.currency} {row.ratePerSession} a session
                      </p>
                    )}
                  </div>
                  {/* The word carries the meaning; the dot only repeats it. */}
                  <StatusDot
                    tone={expired ? "warn" : left === 0 ? "idle" : "ok"}
                    label={expired ? "Past its expiry" : left === 0 ? "All sessions used" : "Active"}
                  />
                </div>

                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <div className="min-w-0">
                    <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                      Sessions
                    </p>
                    <p className="ac-data" style={{ color: "var(--ac-ink)" }}>
                      {row.sessionsUsed} of {row.sessionsTotal} used — {left} left
                    </p>
                    <TrackMeter
                      className="mt-1"
                      value={row.sessionsUsed}
                      max={row.sessionsTotal || 1}
                      tone={left === 0 ? "warn" : "info"}
                    />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                      Period
                    </p>
                    <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink)" }}>
                      <Timestamp value={row.startsAt} /> to{" "}
                      {row.expiresAt ? <Timestamp value={row.expiresAt} /> : "no end date recorded"}
                    </p>
                  </div>
                  <div className="min-w-0">
                    <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                      Assigned by
                    </p>
                    <p className="truncate text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink)" }}>
                      {row.assignedByName ??
                        (row.assignedById ? <Ref value={row.assignedById} /> : "Bought by the student")}
                    </p>
                    {row.assignedAt && (
                      <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                        <Timestamp value={row.assignedAt} />
                      </p>
                    )}
                  </div>
                </div>

                <p className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                  {row.assignmentNote ?? "No note was recorded for this one."}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * The first password, generated server-side with a CSPRNG.
 *
 * On the server so the client hydrates the same value it was sent, and with
 * `randomInt` rather than Math.random because this is a credential — even a
 * temporary one handed to a new account.
 */
function suggestPassword(): string {
  const words = [
    "amber", "basalt", "cedar", "delta", "ember", "fjord", "granite", "harbour",
    "indigo", "juniper", "kelp", "lantern", "meadow", "nimbus", "onyx", "pumice",
  ];
  const pick = () => words[randomInt(words.length)]!;
  return `${pick()}-${pick()}-${randomInt(1000, 10000)}`;
}
