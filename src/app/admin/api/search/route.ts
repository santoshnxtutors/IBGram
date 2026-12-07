import { Prisma } from "@prisma/client";
import type { NextRequest } from "next/server";

import { jsonNoStore } from "@/lib/cache/revalidation";
import { prisma } from "@/lib/db";
import { canSeeContactDetails, isResponse, requireCapabilityForApi } from "../../_lib/access";
import { requireAdminRequest } from "../../_lib/admin-auth";
import { maskEmail, maskPhone } from "../../_lib/masking";
import {
  MAX_GROUP_RESULTS,
  MIN_RECORD_QUERY,
  RECORD_KIND_LABEL,
  type CommandAction,
  type CommandDestination,
  type CommandRecord,
  type CommandSearchResponse,
  type RecordKind,
  allowedActions,
  allowedRecordKinds,
  looksLikePhone,
  normalisePhone,
  normaliseQuery,
  rankByLabel,
  scoreRecordMatch,
} from "../../_ui/command-search";
import { FILTER_PARAM, serialiseFilters } from "../../_ui/ledger-filters";
import { NAV_ITEMS } from "../../_ui/nav";

/**
 * What the command palette can reach: pages, people and verbs.
 *
 * Every group is filtered by what the caller holds, not by what the client
 * asked for — the palette is a search box over the whole console, so an
 * ungated one would be the fastest possible way to enumerate rows a viewer may
 * not see. Contact details come back masked; seeing a real number is still a
 * reason-gated reveal on the record itself.
 *
 * ponytail: the three lookups are `ILIKE '%…%'` sequential scans capped at 8
 * rows each, which is right for tens of thousands of rows and wrong for
 * millions. The upgrade is a pg_trgm GIN index per searched column, which is a
 * migration rather than a code change — so it waits until the scans show up in
 * a slow query log.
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

type StudentRow = PersonRow & { hasProfile: boolean };

/**
 * `%` and `_` are wildcards in ILIKE, and a backslash is its escape character.
 * Without this, searching for "100%" matches every row.
 */
function likeArgument(value: string): string {
  return `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/** Phone columns hold whatever the person typed, so compare the digits only. */
const PHONE_DIGITS = (column: Prisma.Sql) =>
  Prisma.sql`regexp_replace(COALESCE(${column}, ''), '[^0-9]', '', 'g')`;

async function findTutors(text: string | null, email: string | null, phone: string | null): Promise<PersonRow[]> {
  const matches: Prisma.Sql[] = [];
  if (text) matches.push(Prisma.sql`"displayName" ILIKE ${text}`);
  if (email) matches.push(Prisma.sql`"email" ILIKE ${email}`);
  if (phone) matches.push(Prisma.sql`${PHONE_DIGITS(Prisma.sql`"phone"`)} LIKE ${phone}`);
  if (matches.length === 0) return [];

  return prisma.$queryRaw<PersonRow[]>`
    SELECT "id", "displayName" AS name, "email", "phone", "status"::text AS status
    FROM "Tutor"
    WHERE "deletedAt" IS NULL AND (${Prisma.join(matches, " OR ")})
    ORDER BY "updatedAt" DESC
    LIMIT ${Prisma.raw(String(CANDIDATES_PER_KIND))}`;
}

async function findStudents(text: string | null, email: string | null, phone: string | null): Promise<StudentRow[]> {
  const matches: Prisma.Sql[] = [];
  if (text) {
    matches.push(Prisma.sql`(
      u."firstName" ILIKE ${text}
      OR u."lastName" ILIKE ${text}
      OR CONCAT(COALESCE(u."firstName", ''), ' ', COALESCE(u."lastName", '')) ILIKE ${text}
    )`);
  }
  if (email) matches.push(Prisma.sql`u."email" ILIKE ${email}`);
  // A student's number lives on their profile, not on the login account.
  if (phone) matches.push(Prisma.sql`${PHONE_DIGITS(Prisma.sql`sp."phone"`)} LIKE ${phone}`);
  if (matches.length === 0) return [];

  return prisma.$queryRaw<StudentRow[]>`
    SELECT
      u."id",
      NULLIF(TRIM(CONCAT(COALESCE(u."firstName", ''), ' ', COALESCE(u."lastName", ''))), '') AS name,
      u."email",
      sp."phone" AS phone,
      u."status"::text AS status,
      (sp."id" IS NOT NULL) AS "hasProfile"
    FROM "User" u
    LEFT JOIN "StudentProfile" sp ON sp."userId" = u."id"
    WHERE u."deletedAt" IS NULL
      AND u."accountType" = 'student'
      AND (${Prisma.join(matches, " OR ")})
    ORDER BY u."updatedAt" DESC
    LIMIT ${Prisma.raw(String(CANDIDATES_PER_KIND))}`;
}

async function findLeads(text: string | null, email: string | null, phone: string | null): Promise<PersonRow[]> {
  const matches: Prisma.Sql[] = [];
  if (text) matches.push(Prisma.sql`"name" ILIKE ${text}`);
  if (email) matches.push(Prisma.sql`"email" ILIKE ${email}`);
  if (phone) matches.push(Prisma.sql`${PHONE_DIGITS(Prisma.sql`"phone"`)} LIKE ${phone}`);
  if (matches.length === 0) return [];

  return prisma.$queryRaw<PersonRow[]>`
    SELECT "id", "name", "email", "phone", "status"::text AS status
    FROM "ContactLead"
    WHERE ${Prisma.join(matches, " OR ")}
    ORDER BY "createdAt" DESC
    LIMIT ${Prisma.raw(String(CANDIDATES_PER_KIND))}`;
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
 * Tutors have a detail page. Leads do not, so the link is the leads table
 * pre-filtered to the one row — the same URL the filter sheet produces, which
 * is the console's sanctioned way to address a lead. Students land on the queue
 * they are worked in; a student record page arrives with People 360°.
 */
function hrefOf(kind: RecordKind, row: PersonRow | StudentRow): string {
  if (kind === "tutor") return `/admin/tutors/${row.id}`;
  if (kind === "student") {
    return "hasProfile" in row && row.hasProfile ? "/admin/student-signups" : "/admin/accounts";
  }
  // By id, never by address. This link used to serialise `email is <address>`,
  // which wrote the real address into the URL, the browser history and the DOM
  // -- next to a `label` and `detail` that masked the same address for the same
  // viewer, and with no `pii.reveal` check and no reveal audit row anywhere in
  // the path. The id addresses exactly one row, says nothing about the person,
  // and is already in `label`-less use as `record.id` on the client.
  const filter = serialiseFilters([{ key: "id", op: "is", value: row.id }]);
  return filter ? `/admin/leads?${FILTER_PARAM}=${encodeURIComponent(filter)}` : "/admin/leads";
}

function toRecord(kind: RecordKind, row: PersonRow | StudentRow): CommandRecord {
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
    // typed query is, because three groups have to share one short list.
    query ? MAX_GROUP_RESULTS : undefined,
  ).map((item) => ({ label: item.label, href: item.href, group: item.group }));

  const actions: CommandAction[] = rankByLabel(query, allowedActions(held), MAX_GROUP_RESULTS).map(
    (action) => ({ id: action.id, label: action.label, href: action.href, group: action.group }),
  );

  const kinds = allowedRecordKinds(held);
  const records: CommandRecord[] = [];

  if (query.length >= MIN_RECORD_QUERY && kinds.length > 0) {
    const text = likeArgument(query);
    // Matching on an address or a number is a read of it: probing digits until
    // a row appears rebuilds what the mask hides. So those arms run only for
    // people who see contact details anyway; names stay searchable for all.
    const contact = await canSeeContactDetails();
    const email = contact ? text : null;
    // Only looked up as a number when the query reads as one; otherwise
    // "Priya 98765" would match every phone containing 98765.
    const phone = contact && looksLikePhone(query) ? `%${normalisePhone(query)}%` : null;

    // A kind the viewer may not see is never queried, so there is no masked
    // row to leak and no cost to the lookup either.
    const [tutors, students, leads] = await Promise.all([
      kinds.includes("tutor") ? findTutors(text, email, phone) : Promise.resolve<PersonRow[]>([]),
      kinds.includes("student") ? findStudents(text, email, phone) : Promise.resolve<StudentRow[]>([]),
      kinds.includes("lead") ? findLeads(text, email, phone) : Promise.resolve<PersonRow[]>([]),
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
  }

  const body: CommandSearchResponse = { query, destinations, records, actions };
  return jsonNoStore(body);
}
