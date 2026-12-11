import Link from "next/link";

import { PageTitle, Section, Skeleton, studentButton } from "@/components/student";

/** Widths of the jump bar's chips: Upcoming, Homework, Past, Attendance, Where you are, Resources. */
const CHIPS = [96, 112, 64, 116, 128, 104];

/**
 * Classes while its queries run, block for block like the page — header, jump
 * bar, then the first two sections at their real row heights — so nothing
 * jumps when the data lands. The header's links already work.
 */
export default function Loading() {
  const block = { background: "var(--ac-surface-2)" };

  return (
    <div className="flex flex-col gap-7">
      <PageTitle
        title="Classes"
        lede="Your timetable, your homework, and what you covered in each class."
        actions={
          <>
            <Link href="/student/schedule/documents/" {...studentButton("ghost")}>
              IA / EE documents
            </Link>
            <Link href="/student/tutors" {...studentButton("primary")}>
              Book a class
            </Link>
          </>
        }
      />

      <div aria-hidden className="flex gap-2 overflow-hidden py-2.5">
        {CHIPS.map((width, index) => (
          <span key={index} className="h-10 shrink-0 rounded-full motion-safe:animate-pulse" style={{ width, ...block }} />
        ))}
      </div>

      <Section label="Upcoming">
        <Skeleton lines={3} height={104} label="Loading your classes" />
      </Section>

      <Section label="Homework">
        <div aria-hidden className="h-24 rounded-[var(--ac-radius)] motion-safe:animate-pulse" style={block} />
      </Section>
    </div>
  );
}
