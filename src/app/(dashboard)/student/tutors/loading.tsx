import Link from "next/link";

import { PageTitle, Section, Skeleton, studentButton } from "@/components/student";

/**
 * Tutors while its queries run: the same header, the tutor cards and the
 * search panel at their real sizes, so the page does not jump when data lands.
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
      <Section label="Your tutors">
        <Skeleton lines={2} height={248} className="grid gap-4 lg:grid-cols-2" label="Loading your tutors" />
      </Section>
      <Section label="Find a tutor">
        <Skeleton lines={1} height={188} label="Loading the tutor search" />
      </Section>
    </div>
  );
}
