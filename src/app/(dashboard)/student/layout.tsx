import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerUser } from "@/lib/auth/server";
import { deletionBanner } from "@/lib/student/account-extras";

import { DeletionBanner } from "./account/_components/deletion-panel";

/**
 * The student tree, and the role gate on it (studentplan.md S0: "Role redirect
 * so a student landing on `/tutor` is routed correctly" — the same gate, both
 * directions).
 *
 * ## Why this is a server redirect and not the `useEffect` it replaces
 *
 * The old `/student` page did this on the client:
 *
 * ```ts
 * useEffect(() => { if (user?.accountType === "tutor") router.replace("/tutor"); }, [user]);
 * ```
 *
 * Which means a tutor opening `/student` downloaded the student dashboard,
 * rendered it, fetched four endpoints as a student, and only then navigated
 * away. They saw a flash of somebody else's dashboard — and on a slow
 * connection, rather more than a flash. Here the redirect happens before any
 * HTML is sent, and the other six student pages get it too, which the page
 * component never covered.
 *
 * ## Why only an explicit `"tutor"` is moved
 *
 * Not `accountType !== "student"`. Accounts exist whose type is null — older
 * sign-ups and some Google ones — and treating "not a student" as "must be a
 * tutor" would bounce them into a dashboard with no tutor profile behind it,
 * from which the tutor gate would bounce them back. A redirect loop is worse
 * than a slightly wrong page, so anything that is not clearly the other role
 * is left where it asked to be.
 */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function StudentLayout({ children }: { children: React.ReactNode }) {
  const user = await getServerUser();
  // Signed out is the parent layout's job; it has already redirected.
  if (user?.accountType === "tutor") redirect("/tutor");

  // Phase 14: a pending "delete my account" is said on every page, with the
  // way back beside it. Never throws; before the migration it is absent.
  const banner = user ? await deletionBanner(user.id) : null;

  return (
    <>
      {banner && <DeletionBanner onLabel={banner.onLabel} daysLeft={banner.daysLeft} />}
      {children}
    </>
  );
}
