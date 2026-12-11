import { PageTitle, Skeleton } from "@/components/student";

/** Messages while its queries run: the tabs, the notice and the threads, at their real heights. */
export default function Loading() {
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PageTitle title="Messages" lede="Loading your conversations." />
      <div className="flex min-w-0 flex-col gap-5">
        <Skeleton lines={1} height={52} className="w-full sm:max-w-md" label="Loading your conversations" />
        <Skeleton lines={4} height={64} label="Loading your conversations" />
      </div>
    </div>
  );
}
