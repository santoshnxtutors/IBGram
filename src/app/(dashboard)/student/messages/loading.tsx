import { PageTitle, Section, Skeleton } from "@/components/student";

/** Messages while its queries run, at the real row height so the page does not jump. */
export default function Loading() {
  return (
    <div className="flex flex-col gap-7">
      <PageTitle title="Messages" lede="Loading your conversations." />
      <Section label="Your messages">
        <Skeleton lines={5} height={64} label="Loading your messages" />
      </Section>
    </div>
  );
}
