import Link from "next/link";
import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { canSeeContactDetails, type StaffContext } from "../_lib/access";
import { maskEmail } from "../_lib/masking";
import { scopeWhere, withScope } from "../_lib/scope";

/**
 * "One list of everyone who signs in anywhere" (adminplan Phase 1B). The ledger
 * above it is staff; this search is the students, tutors and parents, each
 * linking to the record that already exists for them.
 */

export const EVERYONE_LIMIT = 25;
const PARENT = { role: { in: ["parent", "guardian"] }, leftAt: null };

export type PersonHit = {
  id: string;
  name: string;
  email: string;
  records: Array<{ label: string; href: string | null }>;
};

export async function findEveryone(viewer: Pick<StaffContext, "scopes">, query: string): Promise<PersonHit[]> {
  const words = query.trim().split(/\s+/).filter(Boolean).slice(0, 5);
  if (words.join("").length < 2) return [];

  // Matching on an address is a read of it, so only people who see contact details match on it.
  const contact = await canSeeContactDetails();
  const named: Prisma.UserWhereInput[] = words.map((word) => {
    const like = { contains: word, mode: "insensitive" as const };
    return { OR: [{ firstName: like }, { lastName: like }, ...(contact ? [{ email: like }] : [])] };
  });

  // A territory narrows students and tutors as on their own ledgers. A parent has
  // no place on file, so is outside every territory.
  const studentScope = scopeWhere(viewer, "students");
  const tutorScope = scopeWhere(viewer, "tutors");
  const scoped = studentScope !== null || tutorScope !== null;
  const kinds: Prisma.UserWhereInput[] = scoped
    ? [
        { accountType: "student", studentProfile: { is: studentScope as Prisma.StudentProfileWhereInput } },
        { tutorProfile: { is: withScope({ deletedAt: null }, tutorScope) as Prisma.TutorWhereInput } },
      ]
    : [{ accountType: { in: ["student", "tutor"] } }, { familyMemberships: { some: PARENT } }];

  const users = await prisma.user.findMany({
    where: { deletedAt: null, AND: [...named, { OR: kinds }] },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    take: EVERYONE_LIMIT,
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      accountType: true,
      studentProfile: { select: { id: true } },
      tutorProfile: { select: { id: true, deletedAt: true } },
      familyMemberships: { where: PARENT, select: { familyId: true } },
    },
  });

  return users.map((user) => {
    const records: PersonHit["records"] = [];
    const tutor = user.tutorProfile && !user.tutorProfile.deletedAt ? user.tutorProfile : null;
    if (tutor) records.push({ label: "Tutor", href: `/admin/tutors/${tutor.id}` });
    else if (user.accountType === "tutor") records.push({ label: "Tutor, no profile yet", href: null });
    if (user.studentProfile) records.push({ label: "Student", href: `/admin/students/${user.id}` });
    else if (user.accountType === "student") records.push({ label: "Student, no profile yet", href: null });
    if (!scoped) {
      for (const { familyId } of user.familyMemberships) {
        records.push({ label: "Parent", href: `/admin/families?family=${encodeURIComponent(familyId)}` });
      }
    }
    return {
      id: user.id,
      name: [user.firstName, user.lastName].filter(Boolean).join(" ") || maskEmail(user.email),
      email: maskEmail(user.email),
      records,
    };
  });
}

/** A plain GET form, so a search is a link and works without JavaScript. */
export function EveryoneSearch({
  query,
  hits,
  error,
}: {
  query: string;
  hits: PersonHit[];
  error: string | null;
}) {
  const field = { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" };
  return (
    <section aria-label="Students, tutors and parents" className="mb-4 flex flex-col gap-2">
      <form method="get" action="/admin/people" className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="everyone-search">
          Search students, tutors and parents
        </label>
        <input
          id="everyone-search"
          name="q"
          defaultValue={query}
          placeholder="Find a student, tutor or parent"
          className="h-9 w-72 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)]"
          style={field}
        />
        <button
          type="submit"
          className="h-9 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-xs)] font-semibold"
          style={field}
        >
          Search
        </button>
      </form>
      {query && (
        <div className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          {error ? (
            <p role="alert">{error}</p>
          ) : hits.length === 0 ? (
            <p>No student, tutor or parent matches. Type at least two letters of a name.</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {hits.map((hit) => (
                <li key={hit.id} className="flex flex-wrap items-center gap-x-3">
                  <strong style={{ color: "var(--ac-ink)" }}>{hit.name}</strong>
                  <span>{hit.email}</span>
                  {hit.records.map((record) =>
                    record.href ? (
                      <Link key={record.href} href={record.href} className="font-semibold underline">
                        {record.label}
                      </Link>
                    ) : (
                      <span key={record.label}>{record.label}</span>
                    ),
                  )}
                </li>
              ))}
            </ul>
          )}
          {hits.length === EVERYONE_LIMIT && <p>First {EVERYONE_LIMIT} shown. Type more of the name.</p>}
        </div>
      )}
    </section>
  );
}
