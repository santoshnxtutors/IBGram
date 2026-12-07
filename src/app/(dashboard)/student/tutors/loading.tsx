import { PageTitle, Section, Skeleton } from "@/components/student";

/** Tutors while its queries run, at the real row height so the page does not jump. */
export default function Loading() {
  return (
    <div className="flex flex-col gap-7">
      <PageTitle title="Tutors" lede="Loading your tutors and proposals." />
      <Section label="Your tutors">
        <Skeleton lines={4} height={96} label="Loading your tutors" />
      </Section>
    </div>
  );
}
