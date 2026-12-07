import { PageTitle, Section, Skeleton } from "@/components/student";

/** Payments while its queries run, at the real row height so the page does not jump. */
export default function Loading() {
  return (
    <div className="flex flex-col gap-7">
      <PageTitle title="Payments" lede="Loading your packages, invoices and payments." />
      <Section label="Your payments">
        <Skeleton lines={4} height={72} label="Loading your payments" />
      </Section>
    </div>
  );
}
