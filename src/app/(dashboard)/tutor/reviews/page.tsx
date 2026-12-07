import Link from "next/link";

import { EmptyInvite, NotMigrated, PageTitle, tutorButton } from "@/components/tutor";

import { loadReviews } from "../_lib/t5-data";
import { ReviewsClient } from "./ReviewsClient";

export const dynamic = "force-dynamic";

export default async function TutorReviewsPage() {
  const load = await loadReviews();

  if (!load) {
    return (
      <div className="flex flex-col gap-7">
        <PageTitle title="Reviews from your students" lede="What families said, and what you can do about it." />
        <EmptyInvite
          title="Create your tutor profile first"
          action={
            <Link href="/tutor/profile" {...tutorButton("primary")}>
              Start my profile
            </Link>
          }
        >
          Your review link is built from your profile, so set that up and this page comes alive.
        </EmptyInvite>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-7">
      <PageTitle
        title="Reviews from your students"
        lede="Published reviews show on your public profile and in the tutor directory. You can reply to any of them, ask for one after a class that went well, and dispute one that is not fair."
        actions={
          <Link href={`/tutor-profile/${load.viewer.tutorId}/`} target="_blank" {...tutorButton("ghost")}>
            See my public page
          </Link>
        }
      />

      {load.missing && <NotMigrated what="the reviews and teaching tables" />}

      <ReviewsClient
        slug={load.viewer.slug}
        displayName={load.viewer.displayName}
        rows={load.rows.map((row) => ({
          id: row.id,
          authorName: row.authorName,
          authorRole: row.authorRole,
          location: row.location,
          rating: row.rating,
          quote: row.quote,
          status: row.status,
          rejectionReason: row.rejectionReason,
          replyBody: row.replyBody,
          createdAt: row.createdAt.toISOString(),
        }))}
        askable={load.askable.map((row) => ({
          id: row.id,
          subject: row.subject,
          studentName: row.studentName,
          scheduledAt: row.scheduledAt.toISOString(),
        }))}
      />
    </div>
  );
}
