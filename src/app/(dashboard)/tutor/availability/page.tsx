import type { Metadata } from "next";

import { EmptyInvite, NotMigrated, PageTitle } from "@/components/tutor";

import { AvailabilityEditor } from "./AvailabilityEditor";
import { TeachingNav } from "../_lib/teaching-nav";
import { loadAvailability, tutorScope } from "../_lib/t3-data";

export const metadata: Metadata = { title: "Availability" };
export const dynamic = "force-dynamic";

export default async function TutorAvailabilityPage() {
  const scope = await tutorScope();
  const board = scope ? await loadAvailability(scope, new Date()) : null;

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        title="Availability"
        lede="The hours a student can book you for. Set them once and the booking form fills itself — your time off and anything IB Gram closes for are taken out automatically."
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
