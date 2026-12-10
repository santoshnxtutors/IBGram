import type { ReactNode } from "react";
import type { Prisma } from "@prisma/client";
import Link from "next/link";

import { normaliseImageUrl } from "@/lib/cms/public-tutors";
import { getCountryByCode } from "@/lib/countries";
import { prisma } from "@/lib/db";

import { AdminShell } from "../_components/AdminShell";
import {
  AdminButtonLink,
  AdminEmptyState,
  AdminPageHeader,
  adminFilterHref,
} from "../_components/AdminPrimitives";
import { DeleteAccountButton } from "../_components/DeleteAccountButton";
import { canSeeContactDetails, isMissingTableError, requireCapability } from "../_lib/access";
import { maskEmail, maskPhone } from "../_lib/masking";
import { MetricRail, Panel, Section } from "../_ui/page-shell";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { buildHref, offsetFor, parseMultiSort, parsePage, toPrismaOrderBy } from "../_ui/ledger-state";
import { Money, PersonChip, StatusDot, Timestamp, type DotTone } from "../_ui/marks";
import { RevealField } from "../_ui/RevealField";
import { PublishTutorButton } from "./PublishTutorButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "Tutor signups | IB Gram Admin" };

const BASE_PATH = "/admin/tutor-signups";

/**
 * SECURITY: these keys go straight into `orderBy: { [key]: dir }`, so the
 * allow-list IS the boundary — `parseMultiSort` drops anything not named here.
 * Both are real columns on User. The profile state is NOT sortable: it is
 * derived from three Tutor columns, so an `orderBy: { state: … }` would 500.
 */
const SORTABLE_KEYS = ["createdAt", "lastLoginAt"] as const;

/** Exactly what the `select` below returns. No `any`, no Prisma payload types. */
type Signup = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
  createdAt: Date;
  lastLoginAt: Date | null;
  tutorProfile: {
    id: string;
    slug: string;
    displayName: string;
    email: string | null;
    phone: string | null;
    headline: string | null;
    bio: string | null;
    about: string | null;
    experienceYears: number | null;
    /**
     * Prisma Decimal — an object, so every read goes through `Number(...)`.
     * Absent, with `currency`, for a viewer without `money.rates`: neither is
     * selected for them.
     */
    hourlyRate?: unknown;
    currency?: string;
    avatarUrl: string | null;
    status: string;
    approved: boolean;
    deletedAt: Date | null;
    /** Free-form JSON; shape-checked at the point of use, never trusted. */
    faqs: unknown;
    profile: {
      education: string | null;
      methodology: string | null;
      successRate: string | null;
      responseTime: string | null;
      availabilityText: string | null;
      languages: string[];
      tags: string[];
      metadata: unknown;
    } | null;
    subjects: Array<{ subjectName: string; curriculum: string }>;
    curriculums: Array<{ curriculum: string; programme: string | null }>;
    locations: Array<{
      cityName: string;
      areaName: string | null;
      sectorName: string | null;
      societyName: string | null;
      notes: string | null;
      city: { state: { name: string }; country: { name: string } };
    }>;
  } | null;
};

/** The loose extras /tutor/profile stores on TutorProfile.metadata. */
type Meta = {
  teachingModes?: string[];
  signupCity?: string;
  countriesCovered?: string[];
  qualifications?: Array<{ title: string; description?: string }>;
};

/**
 * Three states, derived rather than stored: a signup has no profile, has one
 * awaiting review, or has one live on /tutors.
 */
const STATE_TONE: Record<string, DotTone> = {
  pending: "warn", // needs someone
  published: "ok",
  none: "idle", // signed up, nothing submitted
};

const STATE_LABEL: Record<string, string> = {
  pending: "Awaiting review",
  published: "Published",
  none: "No profile yet",
};

/** `Object.hasOwn`, never a bare lookup: the key arrives from `?state=`, and
 *  `STATE_TONE["__proto__"]` is truthy. */
function stateTone(value: string): DotTone {
  return Object.hasOwn(STATE_TONE, value) ? STATE_TONE[value]! : "idle";
}

function stateLabel(value: string): string {
  return Object.hasOwn(STATE_LABEL, value) ? STATE_LABEL[value]! : value;
}

/** Only tutors of this kind are in scope; a soft-deleted account is gone. */
const BASE_WHERE = { accountType: "tutor", deletedAt: null } as const;

/**
 * The state filter, expressed in the database rather than in JavaScript.
 *
 * The old page read 500 rows and filtered the array, so both the list and the
 * four counts above it were silently capped at the 500 newest signups. Typed as
 * `Prisma.UserWhereInput` so the enum literal `"active"` is checked against
 * TutorStatus here, at the one place it is written.
 *
 * The three branches partition the base set exactly — a signup either has no
 * live profile, or has one that is active+approved, or has one that is not —
 * which is what lets the rail's "All signups" be their sum.
 */
function stateWhere(state: string | null): Prisma.UserWhereInput {
  if (state === "published") {
    return { tutorProfile: { is: { deletedAt: null, status: "active", approved: true } } };
  }
  if (state === "pending") {
    return { tutorProfile: { is: { deletedAt: null, NOT: { status: "active", approved: true } } } };
  }
  if (state === "none") {
    // A deleted profile counts as "no profile": that is what the page shows.
    return {
      OR: [{ tutorProfile: { is: null } }, { tutorProfile: { is: { deletedAt: { not: null } } } }],
    };
  }
  return {};
}

/** The profile as the page treats it — a soft-deleted one does not exist. */
function liveProfile(row: Signup): NonNullable<Signup["tutorProfile"]> | null {
  return row.tutorProfile && !row.tutorProfile.deletedAt ? row.tutorProfile : null;
}

function signupState(row: Signup): "published" | "pending" | "none" {
  const tutor = liveProfile(row);
  if (!tutor) return "none";
  return tutor.status === "active" && tutor.approved ? "published" : "pending";
}

/**
 * One name per row, used by the primary cell AND by getRowLabel.
 *
 * The last resort is the MASKED login address, never the real one: this string
 * also becomes the row's accessible name, so an unmasked address here would
 * print contact details into the table for every viewer with no reveal logged —
 * exactly what the email column below exists to prevent.
 */
function displayName(row: Signup): string {
  const tutor = liveProfile(row);
  const name = tutor?.displayName || [row.firstName, row.lastName].filter(Boolean).join(" ").trim();
  return name || maskEmail(row.email);
}

/** Normalised for both sources: a /uploads/ path does not load as-is. */
function avatarOf(row: Signup): string | null {
  const raw = liveProfile(row)?.avatarUrl ?? row.avatarUrl;
  return raw ? normaliseImageUrl(raw) || null : null;
}

function metaOf(tutor: NonNullable<Signup["tutorProfile"]> | null): Meta {
  return (tutor?.profile?.metadata ?? {}) as Meta;
}

function uniq(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

/** "A, B, C +4" — a long list must not stretch one row to twice the height. */
function few(values: string[], limit = 4): string {
  if (values.length === 0) return "—";
  return values.length > limit ? `${values.slice(0, limit).join(", ")} +${values.length - limit}` : values.join(", ");
}

function placeOf(tutor: NonNullable<Signup["tutorProfile"]> | null): string | null {
  const location = tutor?.locations[0];
  if (location) return [location.cityName, location.city.state.name, location.city.country.name].join(", ");
  return metaOf(tutor).signupCity ?? null;
}

/**
 * Which record a contact detail may be revealed from.
 *
 * Written as a union of the pairs `REVEALABLE` in _lib/reveal-actions.ts
 * actually accepts, so an unsupported pair — a phone against a User row, say —
 * fails typecheck here rather than rendering a button the server always
 * refuses. User holds only an email; Tutor holds both.
 */
type RevealSubject =
  | { type: "user"; id: string; field: "email" }
  | { type: "tutor"; id: string; field: "phone" | "email" };

/**
 * A contact detail, built for who is looking.
 *
 * An owner or lead reads it directly — see `canSeeContactDetails`. Everyone
 * else gets the masked value plus a reveal control, which is where the written
 * reason, the daily cap and /admin/logs/reveals do their work. Decided on the
 * server rather than hidden in CSS, so the masked string is all that ever
 * reaches the browser and the real value is not in the page source for anybody
 * who opens dev tools.
 *
 * This replaced the page's `mailto:` and `https://wa.me/<digits>` links, which
 * handed out every number in full and left the reveal log saying nobody looked.
 */
function contactNode(
  value: string | null | undefined,
  subject: RevealSubject,
  label: string,
  showContact: boolean,
): ReactNode {
  if (!value) return "—";
  if (showContact) return value;
  return (
    <RevealField
      masked={subject.field === "email" ? maskEmail(value) : maskPhone(value)}
      subjectType={subject.type}
      subjectId={subject.id}
      field={subject.field}
      label={label}
    />
  );
}

/**
 * Nine columns, every one of them budgeted.
 *
 * The Ledger switches to `table-layout: fixed` only when EVERY column declares
 * a width, and it has to here. Under the default `auto` layout this table sized
 * itself by its content and the result was unusable: the tutor cell took about
 * 900 pixels on the strength of one long headline, the text columns were
 * squeezed to a word per line, and the publish button — which already asked for
 * 7.5rem — came out around ten pixels wide with "Unpublish" running down the
 * page one letter at a time.
 *
 * The budget sums to roughly 91rem, which is wider than most screens on
 * purpose: a dense queue scrolls sideways inside the card, with the tutor
 * column frozen, rather than compressing nine columns into a viewport that
 * cannot hold them.
 */
function buildColumns(showContact: boolean): Array<LedgerColumn<Signup>> {
  return [
    {
      key: "name",
      header: "Tutor",
      width: "17rem",
      primary: true,
      cell: (row) => (
        <PersonChip
          name={displayName(row)}
          detail={liveProfile(row)?.headline ?? undefined}
          photoUrl={avatarOf(row)}
        />
      ),
    },
    {
      key: "state",
      header: "Profile",
      width: "9rem",
      cell: (row) => {
        const state = signupState(row);
        return <StatusDot tone={stateTone(state)} label={stateLabel(state)} />;
      },
    },
    {
      key: "subjects",
      header: "Subjects",
      width: "13rem",
      hideOnMobile: true,
      cell: (row) => few(uniq(liveProfile(row)?.subjects.map((subject) => subject.subjectName) ?? [])),
    },
    {
      key: "place",
      header: "Based in",
      width: "11rem",
      hideOnMobile: true,
      cell: (row) => placeOf(liveProfile(row)) ?? "—",
    },
    {
      key: "email",
      header: "Login email",
      width: "15rem",
      cell: (row) =>
        contactNode(
          row.email,
          { type: "user", id: row.id, field: "email" },
          `${displayName(row)}'s login email`,
          showContact,
        ),
    },
    {
      key: "phone",
      header: "WhatsApp",
      width: "11rem",
      hideOnMobile: true,
      cell: (row) => {
        const tutor = liveProfile(row);
        if (!tutor) return "—";
        return contactNode(
          tutor.phone,
          { type: "tutor", id: tutor.id, field: "phone" },
          `${displayName(row)}'s phone number`,
          showContact,
        );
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
    {
      // The queue action, in the row: this page exists to take a submitted
      // profile live, and making that a two-click trip through the detail
      // panel is the one regression a denser table could not justify.
      key: "publish",
      header: "",
      width: "7.5rem",
      cell: (row) => {
        const tutor = liveProfile(row);
        if (!tutor) return "—";
        return <PublishTutorButton tutorId={tutor.id} published={signupState(row) === "published"} />;
      },
    },
  ];
}

export default async function AdminTutorSignupsPage({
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
  // boundary. `requireCapability` calls notFound(), so refusal now looks like a
  // missing route and nothing — not a query, not a count — runs above it.
  const viewer = await requireCapability("people.view");
  // The rate a tutor asked for is finance: not read, and not shown, without it.
  const showRates = viewer.capabilities.has("money.rates");
  const query = await searchParams;

  // Validated against the state vocabulary, so a crafted `?state=<anything>`
  // cannot reach the `where`.
  const state =
    typeof query.state === "string" && Object.hasOwn(STATE_LABEL, query.state) ? query.state : null;
  const where: Prisma.UserWhereInput = { ...BASE_WHERE, ...stateWhere(state) };

  const sort = parseMultiSort(query, SORTABLE_KEYS);
  const page = parsePage(query);
  const orderBy = sort.length > 0 ? toPrismaOrderBy(sort) : [{ createdAt: "desc" as const }];

  // `?signup=<id>` is what expands one signup, so the open record is part of
  // the page's URL state like the filter and the sort, and a pasted link
  // reopens it with the same table underneath.
  const openId = typeof query.signup === "string" ? query.signup.trim() : "";

  let rows: Signup[] = [];
  let total = 0;
  let counts: Array<{ state: string; count: number }> = [];
  let loadError: string | null = null;

  try {
    const [found, matching, pending, published, none] = await Promise.all([
      prisma.user.findMany({
        where,
        orderBy,
        skip: offsetFor(page),
        take: page.pageSize,
        // Never a blanket select: a User row carries a passwordHash.
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          avatarUrl: true,
          createdAt: true,
          lastLoginAt: true,
          tutorProfile: {
            select: {
              id: true,
              slug: true,
              displayName: true,
              email: true,
              phone: true,
              headline: true,
              bio: true,
              about: true,
              experienceYears: true,
              hourlyRate: showRates,
              currency: showRates,
              avatarUrl: true,
              status: true,
              approved: true,
              deletedAt: true,
              faqs: true,
              profile: {
                select: {
                  education: true,
                  methodology: true,
                  successRate: true,
                  responseTime: true,
                  availabilityText: true,
                  languages: true,
                  tags: true,
                  metadata: true,
                },
              },
              subjects: { select: { subjectName: true, curriculum: true }, orderBy: { priority: "asc" } },
              curriculums: { select: { curriculum: true, programme: true } },
              locations: {
                select: {
                  cityName: true,
                  areaName: true,
                  sectorName: true,
                  societyName: true,
                  notes: true,
                  city: { select: { state: { select: { name: true } }, country: { select: { name: true } } } },
                },
                orderBy: { priority: "asc" },
              },
            },
          },
        },
      }),
      // A separate count, not `rows.length`: with a page size of 50 the latter
      // is 50 however many match, and every "N matching" downstream is wrong.
      prisma.user.count({ where }),
      // The rail counts every signup, not the page: three counts across the
      // whole table, because a figure derived from 50 loaded rows is wrong the
      // moment there is a second page.
      prisma.user.count({ where: { ...BASE_WHERE, ...stateWhere("pending") } }),
      prisma.user.count({ where: { ...BASE_WHERE, ...stateWhere("published") } }),
      prisma.user.count({ where: { ...BASE_WHERE, ...stateWhere("none") } }),
    ]);
    rows = found;
    total = matching;
    counts = [
      { state: "pending", count: pending },
      { state: "published", count: published },
      { state: "none", count: none },
    ];
  } catch (error) {
    // isMissingTableError is matched by CODE (P2021/42P01) and means only "not
    // migrated here" — every other failure keeps its own message.
    loadError = isMissingTableError(error)
      ? "The tutor tables are not available on this environment yet."
      : error instanceof Error
        ? error.message
        : "Could not load tutor signups.";
  }

  const showContact = await canSeeContactDetails();
  const columns = buildColumns(showContact);

  const byState = (value: string) => counts.find((entry) => entry.state === value)?.count ?? 0;
  // The three states partition the set, so their sum is every signup — one
  // fewer round trip than a fourth count that would have to agree with them.
  const allCount = counts.reduce((sum, entry) => sum + entry.count, 0);
  // Clicking the active metric clears the filter, and changing it drops ?page
  // and ?sort — staying on page 7 of a different result set is a bug.
  const filterHref = (value: string) =>
    adminFilterHref(BASE_PATH, { state: state ?? undefined }, "state", value);

  const open = openId ? (rows.find((row) => row.id === openId) ?? null) : null;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Tutors"
        title="Tutor signups"
        description="Tutors who created an account on the website, and the profile they submitted. Work the awaiting-review queue from here: open a row for the whole submission, then publish it to put the profile live on /tutors."
        // AdminButtonLink, not a hand-rolled <Link>: /admin/student-signups and
        // /admin/accounts both carry the same header action, and three copies of
        // the same button drift apart one token at a time.
        actions={<AdminButtonLink href="/admin/accounts">Add tutor account</AdminButtonLink>}
      />

      <MetricRail
        metrics={[
          { label: "All signups", value: allCount, href: BASE_PATH, active: !state },
          {
            label: "Awaiting review",
            value: byState("pending"),
            href: filterHref("pending"),
            active: state === "pending",
          },
          {
            label: "Published",
            value: byState("published"),
            href: filterHref("published"),
            active: state === "published",
          },
          {
            label: "No profile yet",
            value: byState("none"),
            href: filterHref("none"),
            active: state === "none",
          },
          { label: "Matching filter", value: total },
        ]}
      />

      <Ledger
        caption="Tutor signups, newest first, with the state of each submitted profile"
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        getRowLabel={(row) => displayName(row)}
        getRowHref={(row) => buildHref(BASE_PATH, query, { signup: row.id })}
        getRowState={(row) => {
          if (row.id === openId) return "active";
          const value = signupState(row);
          if (value === "pending") return "attention";
          return value === "published" ? "done" : "idle";
        }}
        multiSort={sort}
        basePath={BASE_PATH}
        query={query}
        total={total}
        pageState={page}
        error={loadError}
        empty={{
          title: state ? "No tutor signups match this filter" : "No tutor signups yet",
          detail: state
            ? "Clear the filter above to see every signup."
            : "Tutors appear here as soon as somebody creates an account at /signup.",
        }}
      />

      {/* Suppressed while the table could not load: the Ledger is already
          showing why, and "that signup is not in this view" on top of it
          blames the filter for a database failure. */}
      {openId && !loadError && (
        <Section
          label={open ? displayName(open) : "Full details"}
          actions={
            <Link
              href={buildHref(BASE_PATH, query, { signup: null })}
              className="text-[length:var(--ac-text-xs)] font-semibold"
              style={{ color: "var(--ac-navy-500)" }}
            >
              Close
            </Link>
          }
        >
          {open ? (
            <SignupDetails row={open} showContact={showContact} showRates={showRates} />
          ) : (
            <AdminEmptyState
              title="That signup is not in this view"
              detail="It may be on another page, or outside the filter above. Clear the filter and try again."
            />
          )}
        </Section>
      )}
    </AdminShell>
  );
}

/**
 * One signup in full.
 *
 * Deliberately NOT a table: this is a single record with sixty optional fields,
 * and the Ledger exists to replace the stack of cards this used to be — not to
 * swallow the one place where label/value pairs are the honest layout. Same
 * tokens, same type scale, same hairline elevation as the rest of the console.
 */
function SignupDetails({
  row,
  showContact,
  showRates,
}: {
  row: Signup;
  showContact: boolean;
  showRates: boolean;
}) {
  const tutor = liveProfile(row);
  const meta = metaOf(tutor);
  const location = tutor?.locations[0];
  const ib = tutor?.subjects.filter((subject) => subject.curriculum === "IB").map((s) => s.subjectName) ?? [];
  const igcse = tutor?.subjects.filter((subject) => subject.curriculum === "IGCSE").map((s) => s.subjectName) ?? [];
  const modes = meta.teachingModes ?? [];
  const profileUrl = tutor ? `/tutor-profile/${tutor.slug}/` : null;
  const published = signupState(row) === "published";
  const education = tutor?.profile?.education?.split("\n").map((line) => line.trim()).filter(Boolean) ?? [];
  const qualifications = meta.qualifications ?? [];
  // Shape-checked rather than trusted: `faqs` is a free-form Json column, and
  // an object or a string there would throw inside `.map`.
  const faqs = Array.isArray(tutor?.faqs)
    ? (tutor.faqs as Array<{ question?: string; answer?: string }>)
    : [];
  const countries = meta.countriesCovered?.includes("all")
    ? "All countries (worldwide online)"
    : (meta.countriesCovered ?? []).map((code) => getCountryByCode(code)?.name ?? code.toUpperCase()).join(", ");

  return (
    <Panel className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        {tutor ? (
          <>
            <Link
              href={`/admin/tutors/${tutor.id}/edit`}
              className="inline-flex h-8 items-center rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-xs)] font-semibold"
              style={{
                borderColor: "var(--ac-line-strong)",
                background: "var(--ac-surface)",
                color: "var(--ac-navy-500)",
              }}
            >
              Edit full profile
            </Link>
            {published && profileUrl && (
              <a
                href={profileUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-8 items-center rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-xs)] font-semibold"
                style={{
                  borderColor: "var(--ac-line-strong)",
                  background: "var(--ac-surface)",
                  color: "var(--ac-ok)",
                }}
              >
                View live profile
              </a>
            )}
          </>
        ) : (
          <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
            Signed up but has not submitted a tutor profile yet.
          </p>
        )}
        <span className="ml-auto">
          <DeleteAccountButton userId={row.id} name={displayName(row)} isTutor tutorId={tutor?.id ?? null} />
        </span>
      </div>

      <Group title="Contact (private, IB Gram team only)">
        <Fact
          label="WhatsApp"
          value={
            tutor
              ? contactNode(
                  tutor.phone,
                  { type: "tutor", id: tutor.id, field: "phone" },
                  `${displayName(row)}'s phone number`,
                  showContact,
                )
              : null
          }
        />
        <Fact
          label="Contact email"
          value={
            tutor
              ? contactNode(
                  tutor.email,
                  { type: "tutor", id: tutor.id, field: "email" },
                  `${displayName(row)}'s contact email`,
                  showContact,
                )
              : null
          }
        />
        <Fact
          label="Login email"
          value={contactNode(
            row.email,
            { type: "user", id: row.id, field: "email" },
            `${displayName(row)}'s login email`,
            showContact,
          )}
        />
        <Fact label="Signed up" value={<Timestamp value={row.createdAt} />} />
        <Fact label="Last login" value={<Timestamp value={row.lastLoginAt} />} />
      </Group>

      {tutor && (
        <>
          <Group title="Profile">
            <Fact label="Profile link" value={profileUrl ? `ibgram.com${profileUrl}` : null} />
            <Fact label="Headline" value={tutor.headline} />
            <Fact label="Short bio" value={tutor.bio} wide />
            <Fact label="About" value={tutor.about} wide />
          </Group>

          <Group title="Teaching">
            <Fact label="Curricula" value={uniq(tutor.curriculums.map((entry) => entry.curriculum)).join(", ")} />
            <Fact label="IB programmes" value={uniq(tutor.curriculums.map((entry) => entry.programme)).join(", ")} />
            <Fact label="IB subjects" value={ib.join(", ")} />
            <Fact label="IGCSE subjects" value={igcse.join(", ")} />
            <Fact label="Teaching modes" value={modes.join(", ")} />
            <Fact label="Specialties" value={tutor.profile?.tags.join(", ")} />
            <Fact label="Languages" value={tutor.profile?.languages.join(", ")} />
            <Fact label="Methodology" value={tutor.profile?.methodology} wide />
          </Group>

          <Group title={showRates ? "Experience, fees and availability" : "Experience and availability"}>
            <Fact
              label="Experience"
              value={tutor.experienceYears != null ? `${tutor.experienceYears} years` : null}
            />
            {showRates && (
              <Fact
                label="Hourly rate"
                // Decimal is an object, so it goes through Number() before Money.
                value={
                  tutor.hourlyRate != null ? (
                    <Money amount={Number(tutor.hourlyRate)} currency={tutor.currency ?? "INR"} />
                  ) : null
                }
              />
            )}
            <Fact label="Success rate" value={tutor.profile?.successRate} />
            <Fact label="Response time" value={tutor.profile?.responseTime} />
            <Fact label="Availability" value={tutor.profile?.availabilityText} />
          </Group>

          <Group title="Location and coverage">
            <Fact label="City" value={location?.cityName ?? meta.signupCity} />
            <Fact label="State" value={location?.city.state.name} />
            <Fact label="Country" value={location?.city.country.name} />
            <Fact label="Areas" value={uniq(tutor.locations.map((entry) => entry.areaName)).join(", ")} />
            <Fact label="Sectors" value={uniq(tutor.locations.map((entry) => entry.sectorName)).join(", ")} />
            <Fact label="Societies" value={uniq(tutor.locations.map((entry) => entry.societyName)).join(", ")} />
            <Fact label="Travel notes" value={location?.notes} />
            <Fact label="Countries covered" value={countries} wide />
          </Group>

          {(education.length > 0 || qualifications.length > 0) && (
            <Group title="Education and qualifications">
              {education.length > 0 && <FactList label="Education" items={education} />}
              {qualifications.length > 0 && (
                <FactList
                  label="Qualifications"
                  items={qualifications.map((entry) =>
                    entry.description ? `${entry.title}: ${entry.description}` : entry.title,
                  )}
                />
              )}
            </Group>
          )}

          {faqs.length > 0 && (
            <section>
              <h3 className="ac-section">FAQs ({faqs.length})</h3>
              <div className="mt-2 space-y-2">
                {faqs.map((faq, index) => (
                  <div
                    key={index}
                    className="rounded-[var(--ac-radius-sm)] border p-3"
                    style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
                  >
                    <p className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink)" }}>
                      {faq.question ?? "—"}
                    </p>
                    <p
                      className="mt-1 whitespace-pre-line break-words text-[length:var(--ac-text-sm)]"
                      style={{ color: "var(--ac-ink-2)" }}
                    >
                      {faq.answer ?? "—"}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </Panel>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="ac-section">{title}</h3>
      <dl className="mt-2 grid gap-x-6 gap-y-1.5 sm:grid-cols-2">{children}</dl>
    </section>
  );
}

/** Renders nothing for an absent value, so an empty profile is not 60 em dashes. */
function Fact({ label, value, wide }: { label: string; value?: ReactNode; wide?: boolean }) {
  if (value === null || value === undefined || value === "" || value === "—") return null;
  return (
    <div className={`flex min-w-0 gap-2 ${wide ? "sm:col-span-2" : ""}`}>
      <dt
        className="w-32 shrink-0 text-[length:var(--ac-text-xs)] font-semibold"
        style={{ color: "var(--ac-ink-3)" }}
      >
        {label}
      </dt>
      <dd
        className="min-w-0 whitespace-pre-line break-words text-[length:var(--ac-text-sm)]"
        style={{ color: "var(--ac-ink)" }}
      >
        {value}
      </dd>
    </div>
  );
}

function FactList({ label, items }: { label: string; items: string[] }) {
  return (
    <div className="flex min-w-0 gap-2 sm:col-span-2">
      <dt
        className="w-32 shrink-0 text-[length:var(--ac-text-xs)] font-semibold"
        style={{ color: "var(--ac-ink-3)" }}
      >
        {label}
      </dt>
      <dd className="min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink)" }}>
        <ul>
          {items.map((item) => (
            <li key={item} className="break-words">
              {item}
            </li>
          ))}
        </ul>
      </dd>
    </div>
  );
}
