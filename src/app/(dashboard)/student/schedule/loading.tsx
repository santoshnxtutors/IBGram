import { PageTitle, Section, Skeleton } from "@/components/student";

/** Classes while its queries run, at the real row height so the page does not jump. */
export default function Loading() {
  return (
    <div className="flex flex-col gap-7">
      <PageTitle title="Classes" lede="Loading your classes, homework and resources." />
      <Section label="Your classes">
        <Skeleton lines={5} height={72} label="Loading your classes" />
      </Section>
    </div>
  );
}
