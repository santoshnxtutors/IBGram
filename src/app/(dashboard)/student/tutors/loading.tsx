import Link from "next/link";

import { PageTitle, Section, Skeleton, studentButton } from "@/components/student";

/**
 * Tutors while its queries run: the same header, jump bar and five sections at
 * their real sizes, so the page does not jump when data lands.
 */
export default function Loading() {
  return (
    <div className="flex flex-col gap-8">
      <PageTitle
        title="Tutors"
        lede="Your tutors, their proposals, and every verified IB and IGCSE tutor. Demos are free."
        actions={
          <Link href="/student/requests" {...studentButton("primary")}>
            Ask for a tutor
          </Link>
        }
      />
      <Skeleton lines={1} height={44} label="Loading the page sections" />
      <Section label="Your tutors">
        <Skeleton lines={2} height={248} className="grid gap-4 lg:grid-cols-2" label="Loading your tutors" />
      </Section>
      <Section label="Waiting on you">
        <Skeleton lines={1} height={160} label="Loading proposals from tutors" />
      </Section>
      <Section label="Demos you asked for">
        <Skeleton lines={1} height={160} label="Loading your demos" />
      </Section>
      <Section label="Shortlist">
        <Skeleton lines={1} height={160} label="Loading your shortlist" />
      </Section>
      <Section label="Find a tutor">
        <Skeleton lines={1} height={188} label="Loading the tutor search" />
      </Section>
    </div>
  );
}
