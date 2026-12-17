import { PageTitle, Skeleton } from "@/components/student";

/**
 * A workspace's own boundary: tapping a paper cover answers at once with the
 * paper's frame, instead of leaving the old page on screen until it loads.
 */
export default function Loading() {
  return (
    <div className="flex flex-col gap-7 sm:gap-8">
      <PageTitle eyebrow="Resources" title="Opening your paper" />
      <Skeleton hero lines={1} height={96} label="Loading the paper" />
      <Skeleton lines={4} height={120} label="Loading the questions" />
    </div>
  );
}
