import { PageTitle, Section, Skeleton } from "@/components/student";

/** Invoice while its queries run, at the real row height so the page does not jump. */
export default function Loading() {
  return (
    <div className="flex flex-col gap-7">
      <PageTitle title="Invoice" lede="Loading this invoice." />
      <Section label="Your invoice">
        <Skeleton lines={6} height={40} label="Loading your invoice" />
      </Section>
    </div>
  );
}
