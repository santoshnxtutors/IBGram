import Link from "next/link";

import { PageTitle, Section, Skeleton, studentButton } from "@/components/student";

/**
 * Ask for a tutor while its reads run, in its own shape rather than Home's:
 * the header, the form card, then the requests.
 */
export default function Loading() {
  return (
    <div className="flex flex-col gap-8">
      <PageTitle
        title="Ask for a tutor"
        lede="Tell us what you need once. Verified tutors who teach it reply with a proposal."
        actions={
          <Link href="/student/tutors" {...studentButton("ghost")}>
            Browse tutors
          </Link>
        }
      />
      <Section label="New request">
        <Skeleton lines={1} height={440} label="Loading the request form" />
      </Section>
      <Section label="Your requests">
        <Skeleton lines={2} height={176} className="grid gap-4 lg:grid-cols-2" label="Loading your requests" />
      </Section>
    </div>
  );
}
