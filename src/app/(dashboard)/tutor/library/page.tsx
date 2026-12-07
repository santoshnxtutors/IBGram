import type { Metadata } from "next";

import { EmptyInvite, NotMigrated, PageTitle } from "@/components/tutor";

import { Library } from "./Library";
import { TeachingNav } from "../_lib/teaching-nav";
import { tutorScope } from "../_lib/t3-data";
import { loadLibrary } from "../_lib/t3-library-data";

export const metadata: Metadata = { title: "My library" };
export const dynamic = "force-dynamic";

export default async function TutorLibraryPage() {
  const scope = await tutorScope();
  const library = scope ? await loadLibrary(scope) : null;

  return (
    <div className="flex flex-col gap-7">
      <PageTitle
        title="My library"
        lede="The plans you teach from and the material you teach with. Both are yours — write a plan once and it is one tap away in every lesson note after that."
      >
        <TeachingNav />
      </PageTitle>

      {!scope ? (
        <EmptyInvite title="Your tutor profile is not set up yet">
          Your library belongs to a tutor profile. Once yours exists, your plans and resources live here.
        </EmptyInvite>
      ) : library === "migration-pending" ? (
        <NotMigrated what="Your library" />
      ) : (
        <Library templates={library!.templates} grouped={library!.grouped} />
      )}
    </div>
  );
}
