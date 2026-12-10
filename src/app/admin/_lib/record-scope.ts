import "server-only";

import { prisma } from "@/lib/db";

import type { StaffContext } from "./access";
import { isUnscoped, reachApplies, scopeWhere, withScope, type ScopedSurface } from "./scope";

/**
 * Territory for one named record: the same `scopeWhere` the lists use, so an id
 * a scoped person cannot see in a list is one they cannot act on either.
 */

type Where = Record<string, unknown>;
// `staffId` and `reach` are optional so a caller holding only territory rows
// still type-checks; without them reach reads as "all".
type Viewer = Pick<StaffContext, "scopes"> & Partial<Pick<StaffContext, "staffId" | "reach">>;

const byId = (id: string): Where => ({ id });

const RECORDS = {
  lead: { model: "contactLead", key: byId, scope: (v: Viewer) => scopeWhere(v, "leads") },
  tutor: { model: "tutor", key: (id: string): Where => ({ OR: [{ id }, { slug: id }] }), scope: (v: Viewer) => scopeWhere(v, "tutors") },
  student: { model: "studentProfile", key: byId, scope: (v: Viewer) => scopeWhere(v, "students") },
  demoRequest: { model: "demoRequest", key: byId, scope: (v: Viewer) => scopeWhere(v, "demos") },
  // Both hang off a tutor, so both take the tutor's place.
  tutorReview: { model: "tutorReview", key: byId, scope: (v: Viewer) => scopeWhere(v, "reviews") },
  reachPage: { model: "tutorReachPage", key: byId, scope: (v: Viewer) => scopeWhere(v, "reviews") },
  // The demand desk's own row, not the website's contact form (`lead`).
  demandLead: { model: "lead", key: byId, scope: (v: Viewer) => scopeWhere(v, "demand") },
  workItem: { model: "workItem", key: byId, scope: (v: Viewer) => scopeWhere(v, "work") },
  // A booking's two sides are logins, not profiles: either one's place counts.
  demoBooking: {
    model: "demoBooking",
    key: byId,
    scope: (v: Viewer): Where => ({
      OR: [
        { tutor: { is: { tutorProfile: { is: scopeWhere(v, "tutors") } } } },
        { student: { is: { studentProfile: { is: scopeWhere(v, "students") } } } },
      ],
    }),
  },
  account: {
    model: "user",
    key: byId,
    scope: (v: Viewer): Where => ({
      OR: [
        { tutorProfile: { is: scopeWhere(v, "tutors") } },
        { studentProfile: { is: scopeWhere(v, "students") } },
      ],
    }),
  },
} as const;

export async function inTerritory(viewer: Viewer, record: keyof typeof RECORDS, id: string): Promise<boolean> {
  // Reach (own/team) narrows leads and work items even for someone with no
  // territory, so only skip the check when neither applies.
  const surface: ScopedSurface | null = record === "demandLead" ? "demand" : record === "workItem" ? "work" : null;
  if (isUnscoped(viewer.scopes) && !(surface && reachApplies(viewer, surface))) return true;
  const { model, key, scope } = RECORDS[record];
  const table = prisma[model] as unknown as { count(args: { where: Where }): Promise<number> };
  const named = key(id);
  const [all, mine] = await Promise.all([
    table.count({ where: named }),
    table.count({ where: withScope(named, scope(viewer)) }),
  ]);
  // EVERY row the key names: a tutor's slug can be renamed to another tutor's id.
  return all > 0 && all === mine;
}

/** The API answer outside the territory: a 404, the same as an id that does not exist. */
export async function refuseOutOfScope(
  viewer: Viewer,
  record: keyof typeof RECORDS,
  id: string,
): Promise<Response | null> {
  if (await inTerritory(viewer, record, id)) return null;
  return Response.json({ error: "Not found." }, { status: 404, headers: { "cache-control": "no-store" } });
}
