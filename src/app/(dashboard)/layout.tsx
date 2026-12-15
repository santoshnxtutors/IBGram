import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PageTitle, Panel } from "@/components/tutor";
import { DashboardFrame } from "@/components/dashboard/DashboardFrame";
import { ViewingAsProvider } from "@/components/dashboard/ViewingAs";
import { ZoneSync } from "@/components/dashboard/ZoneSync";
import { ImpersonationBanner } from "@/app/admin/_components/ImpersonationBanner";
import { viewAsSession } from "@/app/admin/_lib/impersonation";
import { getServerUser } from "@/lib/auth/server";
import { loginPath, PATHNAME_HEADER } from "@/lib/return-to";
import { loadChildren } from "@/lib/student/payments";
import { maintenanceState } from "@/lib/settings/store";

import { MaintenanceGate } from "./MaintenanceGate";

/**
 * Every dashboard route is noindex — the tutor's PUBLIC page is the indexable
 * one. Asserted by src/components/tutor/__tests__/noindex.test.ts.
 */
export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
  },
};

export const dynamic = "force-dynamic";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  /**
   * Gate the whole dashboard: signed-out users go to login, carrying the page
   * they asked for so that signing in resumes it — a class link in an email is
   * worth nothing if it lands on Home.
   *
   * Here and not in each page: the pages keep their own bare
   * `redirect("/login")` guards, and this is still the one that reaches the
   * browser — a page's output sits inside this layout's, so when both refuse,
   * the outer refusal is the one the response is built from.
   */
  const user = await getServerUser();
  if (!user) redirect(loginPath((await headers()).get(PATHNAME_HEADER)));

  // Resolved here rather than in the shell so the rail has a name on the first
  // paint instead of flashing a placeholder while /api/auth/me returns.
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ") || user.email || "Tutor";

  /**
   * W2: the student rail lists "Parent view" only for someone the parent
   * portal has a child to show, by the portal's own rule (`loadChildren`).
   * Tutors never get the student rail, so they skip the read. A failed read
   * hides the link rather than failing every dashboard page over it.
   *
   * Started here and awaited below together with the maintenance and view-as
   * reads: none of the three needs another's answer, and awaiting them one by
   * one held every fresh dashboard load for three database round trips before
   * anything could paint.
   */
  const parentViewRead =
    user.accountType !== "tutor" &&
    loadChildren(user.id)
      .then((children) => children.some((child) => child.studentId !== user.id))
      .catch(() => false);

  /**
   * Maintenance mode, and the reason it is enforced HERE and nowhere else.
   *
   * `/admin` is a different route tree, so turning this on cannot reach the
   * console — not because a path check excludes it, which is the kind of check
   * that gets written backwards, but because the console is simply not inside
   * the thing being gated. Whoever enables it can always turn it off again.
   *
   * It is not enforced on the public marketing pages either, and that is
   * deliberate: those are statically generated in their thousands, and a
   * database read in their layout would turn every one of them dynamic. A
   * static site that still answers during maintenance is the right outcome
   * anyway — the part that is down is the part that writes.
   *
   * The notice renders INSIDE the frame rather than replacing it, so the
   * person keeps their name, their navigation and a way to sign out instead of
   * landing on a dead page.
   *
   * The one route it does NOT replace is the classroom, and `MaintenanceGate`
   * decides that because this layout cannot read the pathname. The reasoning
   * lives in `maintenance-scope.ts`; the short version is that the last line
   * of this notice promises booked classes are unaffected, and it used to be
   * printed over the top of one in progress.
   */
  const [parentView, maintenance, viewing] = await Promise.all([
    parentViewRead,
    maintenanceState(),
    // Null unless this request is honoured as a view-as one (cached with the lookup above).
    viewAsSession(),
  ]);

  return (
    <ViewingAsProvider user={viewing?.user ?? null}>
      <DashboardFrame name={name} parentView={parentView}>
        <ImpersonationBanner surface="dashboard" />
        {/* This browser's time zone, so a class across countries shows on both clocks. Not while staff view as someone. */}
        {!viewing && <ZoneSync />}
        {maintenance.on ? (
          <MaintenanceGate
            notice={
              <div className="space-y-4">
                <PageTitle title="Back shortly" lede={maintenance.message} />
                <Panel className="p-4">
                  <p style={{ color: "var(--ac-ink-2)" }}>
                    {maintenance.until
                      ? `Expected back: ${maintenance.until}.`
                      : "No end time has been given yet."}{" "}
                    Nothing you have booked is cancelled and nothing you have sent is lost. Classes
                    already in your calendar are unaffected.
                  </p>
                </Panel>
              </div>
            }
          >
            {children}
          </MaintenanceGate>
        ) : (
          children
        )}
      </DashboardFrame>
    </ViewingAsProvider>
  );
}
