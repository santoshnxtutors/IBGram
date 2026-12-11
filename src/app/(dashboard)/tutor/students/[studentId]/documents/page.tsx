import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { NotMigrated, PageTitle, tutorButton } from "@/components/tutor";

import { loadIaEe } from "../../../_lib/iaee-data";
import { IaEeDesk } from "./IaEeDesk";

export const metadata: Metadata = { title: "IA / EE documents" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

/**
 * A student's IA / EE drafts between lessons — the same documents the Studio
 * opens in class, with every saved draft kept and restorable.
 */
export default async function TutorIaEePage({
  params,
  searchParams,
}: {
  params: Promise<{ studentId: string }>;
  searchParams: Promise<{ doc?: string }>;
}) {
  const [{ studentId }, { doc }] = await Promise.all([params, searchParams]);
  const view = await loadIaEe(studentId, typeof doc === "string" ? doc : null);
  if (!view) notFound();

  const back = (
    <Link href={`/tutor/students/${studentId}`} {...tutorButton("ghost")}>
      <ArrowLeft className="size-4" aria-hidden /> Student record
    </Link>
  );

  if (view === "not-migrated") {
    return (
      <div className="flex flex-col gap-6 md:gap-8">
        <PageTitle title="IA / EE documents" actions={back} />
        <NotMigrated what="IA / EE documents" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title={`IA / EE · ${view.studentName}`}
        lede="Work on drafts between lessons. Every save is kept below, and any older draft can be brought back."
        actions={back}
      />
      <IaEeDesk view={view} />
    </div>
  );
}
