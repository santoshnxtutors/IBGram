import { PageTitle, Section, Skeleton } from "@/components/student";

/** Payments while its queries run, block for block with the real page so nothing jumps when it lands. */
export default function Loading() {
  return (
    <div className="flex flex-col gap-8">
      <PageTitle title="Payments" lede="Loading your packages, invoices and payments." />
      <Skeleton lines={1} height={196} label="Loading your balance" />
      <Section label="Your packages">
        <Skeleton lines={1} height={240} label="Loading your packages" />
      </Section>
      <Section label="Invoices">
        <Skeleton lines={3} height={72} label="Loading your invoices" />
      </Section>
    </div>
  );
}
