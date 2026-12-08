import { Prisma } from "@prisma/client";
import type { NextRequest } from "next/server";

import { jsonNoStore } from "@/lib/cache/revalidation";
import { prisma } from "@/lib/db";
import { isMissingTableError } from "@/lib/db-errors";
import {
  canSeeContactDetails,
  isResponse,
  requireCapabilityForApi,
  type StaffContext,
} from "../../_lib/access";
import { requireAdminRequest } from "../../_lib/admin-auth";
import { maskEmail, maskPhone } from "../../_lib/masking";
import {
  DEFAULT_DENSITY,
  canSeeView,
  isSavedViewDensity,
  sanitiseClauses,
  sanitiseColumns,
  viewHref,
} from "../../_lib/saved-views";
import { scopeWhere, withScope } from "../../_lib/scope";
import { SURFACE_KEYS, getSurface } from "../../_lib/surfaces";
import {
  MAX_GROUP_RESULTS,
  MIN_RECORD_QUERY,
  RECORD_KIND_LABEL,
  type CommandAction,
  type CommandDestination,
  type CommandRecord,
  type CommandSearchResponse,
  type CommandView,
  type LookupPatterns,
  type RecordKind,
  allowedActions,
  allowedRecordKinds,
  lookupPatterns,
  normaliseQuery,
  rankByLabel,
  scoreRecordMatch,
} from "../../_ui/command-search";
import { FILTER_PARAM, serialiseFilters } from "../../_ui/ledger-filters";
import { NAV_ITEMS } from "../../_ui/nav";

/**
 * What the command palette can reach: pages, saved views, people and verbs.
 *
 * Every group is filtered by what the caller holds, not by what the client
 * asked for — the palette is a search box over the whole console, so an
 * ungated one would be the fastest possible way to enumerate rows a viewer may
 * not see. Contact details come back masked; seeing a real number is still a
 * reason-gated reveal on the record itself.
 *
 * People are found by an indexed PREFIX match (adminplan §9: "< 150ms to first
 * result — indexed prefix search"): `lower(col) LIKE 'q%'` against the btree
 * expression indexes in database/migrations/phase15/030-a3-console-search-indexes.sql.
 *
 * ponytail: a surname, or a fragment from the middle of an address, is not a
 * prefix of anything indexed, so when the prefix finds NOBODY of a kind that
 * kind falls back to the old `%q%` scan. Only misses pay for a scan; a pg_trgm
 * GIN index removes even that if it ever shows up in the slow-query log.
 */

export const dynamic = "force-dynamic";

/** Per entity, before the three kinds are merged and cut to MAX_GROUP_RESULTS. */
const CANDIDATES_PER_KIND = MAX_GROUP_RESULTS;

type PersonRow = {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  status: string | null;
};

const LIMIT = Prisma.raw(String(CANDIDATES_PER_KIND));

/**
 * The phone column reduced to its last ten digits — the national number,
 * whatever prefix the person typed it with. Spelled exactly as the index
 * expression, or Postgres will not use the index.
 */
const PHONE_KEY = (column: Prisma.Sql) =>
  Prisma.sql`right(regexp_replace(COALESCE(${column}, ''), '[^0-9]', '', 'g'), 10)`;

/** All digits, for the contains fallback, where a foreign prefix is not stripped. */
const PHONE_DIGITS = (column: Prisma.Sql) =>
  Prisma.sql`regexp_replace(COALESCE(${column}, ''), '[^0-9]', '', 'g')`;

function phoneArm(column: Prisma.Sql, pattern: string, mode: "prefix" | "contains"): Prisma.Sql {
  return mode === "prefix"
    ? Prisma.sql`${PHONE_KEY(column)} LIKE ${pattern}`
    : Prisma.sql`${PHONE_DIGITS(column)} LIKE ${pattern}`;
}

type Mode = "prefix" | "contains";
type Lookup = { patterns: LookupPatterns; mode: Mode };

async function findTutors({ patterns, mode }: Lookup): Promise<PersonRow[]> {
  const matches: Prisma.Sql[] = [Prisma.sql`lower("displayName") LIKE ${patterns.text}`];
  if (patterns.email) matches.push(Prisma.sql`lower("email") LIKE ${patterns.email}`);
  if (patterns.phone) matches.push(phoneArm(Prisma.sql`"phone"`, patterns.phone, mode));

  return prisma.$queryRaw<PersonRow[]>`
    SELECT "id", "displayName" AS name, "email", "phone", "status"::text AS status
    FROM "Tutor"
    WHERE "deletedAt" IS NULL AND (${Prisma.join(matches, " OR ")})
    ORDER BY "updatedAt" DESC
    LIMIT ${LIMIT}`;
}

/**
 * Students live on `User`; their number lives on `StudentProfile`.
 *
 * Two queries rather than one OR across the join: an OR spanning two tables
 * cannot be answered from either table's index, so the one query would scan.
 */
async function findStudents({ patterns, mode }: Lookup): Promise<PersonRow[]> {
  const select = Prisma.sql`
    SELECT
      u."id",
      NULLIF(TRIM(CONCAT(COALESCE(u."firstName", ''), ' ', COALESCE(u."lastName", ''))), '') AS name,
      u."email",
      sp."phone" AS phone,
      u."status"::text AS status`;
  const scope = Prisma.sql`u."deletedAt" IS NULL AND u."accountType" = 'student'`;

  const byUser: Prisma.Sql[] = [
    // The whole name covers a first-name prefix and "priya me"; the surname
    // arm covers "menon". Both are indexed expressions.
    Prisma.sql`lower(COALESCE(u."firstName", '') || ' ' || COALESCE(u."lastName", '')) LIKE ${patterns.text}`,
    Prisma.sql`lower(u."lastName") LIKE ${patterns.text}`,
  ];
  if (patterns.email) byUser.push(Prisma.sql`lower(u."email") LIKE ${patterns.email}`);

  const queries: Array<Promise<PersonRow[]>> = [
    prisma.$queryRaw<PersonRow[]>`
      ${select}
      FROM "User" u
      LEFT JOIN "StudentProfile" sp ON sp."userId" = u."id"
      WHERE ${scope} AND (${Prisma.join(byUser, " OR ")})
      ORDER BY u."updatedAt" DESC
      LIMIT ${LIMIT}`,
  ];
  if (patterns.phone) {
    queries.push(prisma.$queryRaw<PersonRow[]>`
      ${select}
      FROM "StudentProfile" sp
      JOIN "User" u ON u."id" = sp."userId"
      WHERE ${scope} AND ${phoneArm(Prisma.sql`sp."phone"`, patterns.phone, mode)}
      ORDER BY u."updatedAt" DESC
      LIMIT ${LIMIT}`);
  }

  const seen = new Set<string>();
  return (await Promise.all(queries)).flat().filter((row) => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
}

async function findLeads({ patterns, mode }: Lookup): Promise<PersonRow[]> {
  const matches: Prisma.Sql[] = [Prisma.sql`lower("name") LIKE ${patterns.text}`];
  if (patterns.email) matches.push(Prisma.sql`lower("email") LIKE ${patterns.email}`);
  if (patterns.phone) matches.push(phoneArm(Prisma.sql`"phone"`, patterns.phone, mode));

  return prisma.$queryRaw<PersonRow[]>`
    SELECT "id", "name", "email", "phone", "status"::text AS status
    FROM "ContactLead"
    WHERE ${Prisma.join(matches, " OR ")}
    ORDER BY "createdAt" DESC
    LIMIT ${LIMIT}`;
}

type Keep = (rows: PersonRow[]) => Promise<PersonRow[]>;

/**
 * The candidates inside the viewer's territory. Unscoped staff (owners, global
 * roles) keep everything without a round trip; a scoped operator's candidates
 * are re-read through the same `scopeWhere` the ledgers use.
 *
 * ponytail: filters the newest CANDIDATES_PER_KIND matches, so a common name
 * can hide an in-territory row behind out-of-territory ones; push the
 * territory into the SQL if operators report misses.
 */
function keepIn(ctx: StaffContext, kind: RecordKind): Keep {
  const scope = scopeWhere(ctx, kind === "tutor" ? "tutors" : kind === "student" ? "students" : "leads");
  if (!scope) return async (rows) => rows;
  return async (rows) => {
    if (rows.length === 0) return rows;
    const ids = rows.map((row) => row.id);
    const select = { id: true } as const;
    const found =
      kind === "tutor"
        ? await prisma.tutor.findMany({ where: withScope({ id: { in: ids } }, scope), select })
        : kind === "student"
          ? await prisma.user.findMany({
              where: { id: { in: ids }, studentProfile: { is: scope as Prisma.StudentProfileWhereInput } },
              select,
            })
          : await prisma.contactLead.findMany({ where: withScope({ id: { in: ids } }, scope), select });
    const allowed = new Set(found.map((row) => row.id));
    return rows.filter((row) => allowed.has(row.id));
  };
}

/** Indexed prefix first; the `%q%` scan only when the prefix found nobody in reach. */
async function lookup(
  find: (input: Lookup) => Promise<PersonRow[]>,
  prefix: LookupPatterns,
  contains: LookupPatterns,
  keep: Keep,
): Promise<PersonRow[]> {
  const hits = await keep(await find({ patterns: prefix, mode: "prefix" }));
  return hits.length > 0 ? hits : keep(await find({ patterns: contains, mode: "contains" }));
}

/**
 * The masked second line of a result.
 *
 * The name itself is not masked: every list in the console shows it in full
 * (the leads ledger masks "contact details" and prints `row.name`), and two
 * people called Priya are indistinguishable as "Priya M." — which would defeat
 * the one thing this box is for. What `pii.reveal` guards is the address and
 * the number, and those are masked here for everyone.
 */
function detailOf(row: PersonRow): string {
  const parts = [row.email ? maskEmail(row.email) : null, row.phone ? maskPhone(row.phone) : null]
    .filter((part): part is string => Boolean(part) && part !== "—");
  if (row.status) parts.push(row.status);
  return parts.join(" · ");
}

/**
 * Where a result goes.
 *
 * Tutors and students have record pages; `row.id` for a student is the User
 * id, which `loadStudent360` accepts. Leads do not, so the link is the leads
 * table pre-filtered to the one row — the same URL the filter sheet produces,
 * which is the console's sanctioned way to address a lead.
 */
function hrefOf(kind: RecordKind, row: PersonRow): string {
  if (kind === "tutor") return `/admin/tutors/${row.id}`;
  if (kind === "student") return `/admin/students/${row.id}`;
  // By id, never by address. This link used to serialise `email is <address>`,
  // which wrote the real address into the URL, the browser history and the DOM
  // -- next to a `label` and `detail` that masked the same address for the same
  // viewer, and with no `pii.reveal` check and no reveal audit row anywhere in
  // the path. The id addresses exactly one row, says nothing about the person,
  // and is already in `label`-less use as `record.id` on the client.
  const filter = serialiseFilters([{ key: "id", op: "is", value: row.id }]);
  return filter ? `/admin/leads?${FILTER_PARAM}=${encodeURIComponent(filter)}` : "/admin/leads";
}

function toRecord(kind: RecordKind, row: PersonRow): CommandRecord {
  return {
    kind,
    id: row.id,
    // A nameless row falls back to the MASKED address, never the real one —
    // otherwise the one field most likely to be missing is the one that leaks.
    label: row.name?.trim() || (row.email ? maskEmail(row.email) : "Unnamed"),
    detail: detailOf(row),
    href: hrefOf(kind, row),
    group: RECORD_KIND_LABEL[kind],
  };
}

/**
 * The caller's saved views: their own, plus shared ones from a team they are
 * on — `canSeeView`, the same predicate the tab strip uses — on surfaces they
 * may open at all.
 *
 * Never throws for a missing table: the palette must open before Phase 2's
 * migration has run, it just has no views to offer.
 */
async function findViews(ctx: StaffContext, query: string): Promise<CommandView[]> {
  // The cutover owner has no StaffMember row, so owns no views.
  if (ctx.staffId.startsWith("env:")) return [];
  const held: ReadonlySet<string> = ctx.capabilities;
  const surfaces = SURFACE_KEYS.filter((key) => {
    const surface = getSurface(key);
    return surface !== null && held.has(surface.viewCapability);
  });
  if (surfaces.length === 0) return [];

  try {
    const [memberships, rows] = await Promise.all([
      prisma.teamMember
        .findMany({ where: { staffId: ctx.staffId, leftAt: null }, select: { teamId: true } })
        .catch((error: unknown): Array<{ teamId: string }> => {
          // No Team tables yet: own views still work, nothing is shared.
          if (isMissingTableError(error)) return [];
          throw error;
        }),
      prisma.savedView.findMany({
        where: { surface: { in: surfaces }, OR: [{ staffId: ctx.staffId }, { shared: true }] },
        orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
        // No `take`: `canSeeView` runs below, so a cap here counts other teams'
        // shared views and can push out the caller's own.
        // ponytail: reads every shared view; tens today, push the team filter
        // into `where` if that grows.
        select: {
          id: true,
          staffId: true,
          surface: true,
          name: true,
          filters: true,
          columns: true,
          sort: true,
          density: true,
          shared: true,
          staff: { select: { memberships: { where: { leftAt: null }, select: { teamId: true } } } },
        },
      }),
    ]);

    const viewer = { staffId: ctx.staffId, teamIds: memberships.map((row) => row.teamId) };
    const visible = rows
      .filter((row) =>
        canSeeView(
          {
            staffId: row.staffId,
            shared: row.shared,
            ownerTeamIds: (row.staff?.memberships ?? []).map((membership) => membership.teamId),
          },
          viewer,
        ),
      )
      .map((row) => ({
        id: row.id,
        label: row.name,
        group: getSurface(row.surface)?.label ?? row.surface,
        keywords: "saved view",
        href: viewHref(`/admin/${row.surface}`, {
          id: row.id,
          filters: sanitiseClauses(row.filters),
          columns: sanitiseColumns(row.columns),
          sort: row.sort,
          density: isSavedViewDensity(row.density) ? row.density : DEFAULT_DENSITY,
        }),
      }));

    return rankByLabel(query, visible, MAX_GROUP_RESULTS).map(({ id, label, href, group }) => ({
      id,
      label,
      href,
      group,
    }));
  } catch (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
}

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  // `reading: true`: a GET that lists nothing privileged on its own, and
  // demanding a written reason before an operator may type in a search box
  // would only teach the client to invent one.
  const ctx = await requireCapabilityForApi("people.view", { reading: true });
  if (isResponse(ctx)) return ctx;

  const query = normaliseQuery(new URL(request.url).searchParams.get("q"));
  // Widened to string: nav items and action defs carry capability names as
  // plain strings, and `has` on the narrow set would not accept them.
  const held: ReadonlySet<string> = ctx.capabilities;

  const destinations: CommandDestination[] = rankByLabel(
    query,
    NAV_ITEMS.filter((item) => !item.capability || held.has(item.capability)),
    // The empty query is the console's table of contents, so it is not cut; a
    // typed query is, because the groups have to share one short list.
    query ? MAX_GROUP_RESULTS : undefined,
  ).map((item) => ({ label: item.label, href: item.href, group: item.group }));

  const actions: CommandAction[] = rankByLabel(query, allowedActions(held), MAX_GROUP_RESULTS).map(
    (action) => ({ id: action.id, label: action.label, href: action.href, group: action.group }),
  );

  const kinds = allowedRecordKinds(held);
  const records: CommandRecord[] = [];

  const recordsWork = (async () => {
    if (query.length < MIN_RECORD_QUERY || kinds.length === 0) return;
    // Matching on an address or a number is a read of it: probing digits until
    // a row appears rebuilds what the mask hides. So those arms run only for
    // people who see contact details anyway; names stay searchable for all.
    const contact = await canSeeContactDetails();
    const prefix = lookupPatterns(query, { contact, mode: "prefix" });
    const contains = lookupPatterns(query, { contact, mode: "contains" });

    // A kind the viewer may not see is never queried, so there is no masked
    // row to leak and no cost to the lookup either.
    const none = Promise.resolve<PersonRow[]>([]);
    const [tutors, students, leads] = await Promise.all([
      kinds.includes("tutor") ? lookup(findTutors, prefix, contains, keepIn(ctx, "tutor")) : none,
      kinds.includes("student") ? lookup(findStudents, prefix, contains, keepIn(ctx, "student")) : none,
      kinds.includes("lead") ? lookup(findLeads, prefix, contains, keepIn(ctx, "lead")) : none,
    ]);

    const scored: Array<{ record: CommandRecord; score: number }> = [
      ...tutors.map((row) => ({ kind: "tutor" as const, row })),
      ...students.map((row) => ({ kind: "student" as const, row })),
      ...leads.map((row) => ({ kind: "lead" as const, row })),
    ].map(({ kind, row }) => ({
      record: toRecord(kind, row),
      score: scoreRecordMatch(query, { name: row.name, email: row.email, phone: row.phone }),
    }));

    /**
     * Ranked across the three kinds rather than per kind, so a pasted number
     * that belongs to a lead is the first result even when eight tutors share
     * the surname that was typed before it.
     */
    records.push(
      ...scored
        .sort((a, b) => b.score - a.score || a.record.label.localeCompare(b.record.label))
        .slice(0, MAX_GROUP_RESULTS)
        .map((entry) => entry.record),
    );
  })();

  const [views] = await Promise.all([findViews(ctx, query), recordsWork]);

  const body: CommandSearchResponse = { query, destinations, views, records, actions };
  return jsonNoStore(body);
}
