/**
 * Which allow-listed record a lead's contact details actually live on.
 *
 * `Lead.sourceId` points at four different tables, and the server's reveal
 * allow-list resolves `subjectType` to ONE table. Passing "lead" for every row
 * would send a Tutor id to `contactLead`, where it does not exist — the button
 * would render, the operator would type a reason, and the server would refuse.
 * A control that cannot work is worse than no control.
 *
 * DemoRequest returns null deliberately: it stores studentId/tutorId and holds
 * no contact columns, so those details are revealed from the student record
 * they belong to, not from the demo.
 *
 * It lives here rather than in `page.tsx` because Next.js rejects any export
 * from a page file that is not a route export — a `page.tsx` is a route
 * contract, not a module. Exporting it there failed `next build` during
 * typechecking, 18 minutes in, with an error about an index signature that
 * named neither the file nor the real problem. `page-exports.test.ts` now
 * catches that class of mistake in seconds.
 */
export function revealSubject(row: {
  sourceType: string;
  sourceId: string;
}): { type: string; id: string } | null {
  if (row.sourceType === "ContactLead") return { type: "lead", id: row.sourceId };
  if (row.sourceType === "Tutor") return { type: "tutor", id: row.sourceId };
  if (row.sourceType === "JobApplication") return { type: "jobApplication", id: row.sourceId };
  return null;
}
