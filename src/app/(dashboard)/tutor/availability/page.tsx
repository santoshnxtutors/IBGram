import type { Metadata } from "next";

import { EmptyInvite, NotMigrated, PageTitle } from "@/components/tutor";

import { AvailabilityEditor } from "./AvailabilityEditor";
import { TeachingNav } from "../_lib/teaching-nav";
import { loadAvailability, tutorScope } from "../_lib/t3-data";

export const metadata: Metadata = { title: "Availability" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

export default async function TutorAvailabilityPage() {
  const scope = await tutorScope();
  const board = scope ? await loadAvailability(scope, new Date()) : null;

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title="Availability"
        lede="The hours a student can book you for. Set them once and the booking form fills itself — your time off and any IB Gram closure are taken out automatically."
      >
        <TeachingNav />
      </PageTitle>

      {!scope ? (
        <EmptyInvite title="Your tutor profile is not set up yet">
          Availability belongs to a tutor profile. Once yours exists, the weekly grid appears here.
        </EmptyInvite>
      ) : board === "migration-pending" ? (
        <NotMigrated what="Availability" />
      ) : (
        <AvailabilityEditor board={board!} />
      )}
    </div>
  );
}
