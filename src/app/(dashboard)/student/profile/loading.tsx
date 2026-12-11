import Link from "next/link";

import { PageTitle, Skeleton, studentButton } from "@/components/student";

/**
 * The profile page's own first paint, block for block: it is a client page that
 * shows exactly this while it reads the profile, so the hand-over is seamless.
 * Without this file the nearest boundary was Home's, and Home's title flashed.
 */
export default function Loading() {
  return (
    <div className="flex min-w-0 max-w-[920px] flex-col gap-7">
      <PageTitle
        title="Your profile"
        lede="What you study, where you are, and what you're aiming for. Tutors matched to you see this."
        actions={
          <Link href="/student/account" {...studentButton("ghost")}>
            Account settings
          </Link>
        }
      />
      <Skeleton lines={3} height={160} label="Loading your profile" />
    </div>
  );
}
