import { PageTitle, Section, Skeleton } from "@/components/student";

/** Account while its queries run, at the real row height so the page does not jump. */
export default function Loading() {
  return (
    <div className="flex flex-col gap-7">
      <PageTitle title="Account" lede="Loading your account." />
      <Section label="Your account">
        <Skeleton lines={4} height={64} label="Loading your account" />
      </Section>
    </div>
  );
}
