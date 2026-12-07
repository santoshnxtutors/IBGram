import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerUser } from "@/lib/auth/server";
import { deletionNotice } from "@/lib/tutor/account-deletion";

import { loadDeletionState } from "./_lib/deletion-data";
import { DeletionBanner } from "./settings/AccountDeletion";

/**
 * The tutor tree, and the role gate on it.
 *
 * studentplan.md S0 asks for exactly this direction: "Role redirect so a
 * student landing on `/tutor` is routed correctly." Before this, a student who
 * followed a stale link, a bookmark or an email to any `/tutor/*` route was
 * served the tutor dashboard — which then queried for a tutor profile that
 * does not exist and rendered a page of empty panels and zeroes. It looked
 * like a broken product rather than a wrong door.
 *
 * Only an explicit `"student"` is moved, for the reason the student layout
 * gives in full: accounts exist whose `accountType` is null, and treating
 * "not a tutor" as "must be a student" would bounce them between the two
 * gates for ever. A redirect loop is worse than a slightly wrong page.
 */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function TutorLayout({ children }: { children: React.ReactNode }) {
  const user = await getServerUser();
  // Signed out is the parent layout's job; it has already redirected.
  if (user?.accountType === "student") redirect("/student");
  // A pending 30-day deletion is on every tutor page, with the way back on it.
  const notice = user?.accountType === "tutor" ? deletionNotice((await loadDeletionState()).scheduledFor, new Date()) : null;
  return (
    <>
      {notice && <DeletionBanner sentence={notice.sentence} />}
      {children}
    </>
  );
}
