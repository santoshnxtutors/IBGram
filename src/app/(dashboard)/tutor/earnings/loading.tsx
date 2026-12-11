import { GroupNav, PageTitle, Section, Skeleton } from "@/components/tutor";

/**
 * The shape of the earnings page, while its five queries run.
 *
 * A skeleton of the real thing rather than a spinner, and at the real row
 * height — 96px is what a ledger line occupies once its working and its query
 * control are on it, so the page does not jump when the data lands.
 */
export default function Loading() {
  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle title="Earnings" lede="Loading your lines, the fee applied to each one, and your statements.">
        <GroupNav group="earnings" label="Earnings sections" />
      </PageTitle>
      <Skeleton lines={1} height={120} label="Loading your totals" />
      <Section label="Every line">
        <Skeleton lines={5} height={96} label="Loading your earnings" />
      </Section>
    </div>
  );
}
