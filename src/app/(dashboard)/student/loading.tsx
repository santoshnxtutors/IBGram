import { PageTitle, Skeleton } from "@/components/student";

/**
 * Home while its queries run, in Home's own shape — the next class beside the
 * week, then what needs you beside your tutors — so nothing jumps when the
 * data lands.
 */
export default function Loading() {
  return (
    <div className="@container flex flex-col gap-7 sm:gap-8">
      <PageTitle title="Home" lede="Loading your next class and what needs you." />
      <div className="grid gap-5 @3xl:grid-cols-12 @3xl:gap-6">
        <Skeleton lines={1} height={248} label="Loading your next class" className="min-w-0 @3xl:col-span-7" />
        <Skeleton lines={1} height={248} label="Loading your week" className="min-w-0 @3xl:col-span-5" />
      </div>
      <div className="grid gap-5 @3xl:grid-cols-12 @3xl:gap-6">
        <Skeleton lines={3} height={64} label="Loading what needs you" className="min-w-0 @3xl:col-span-7" />
        <Skeleton lines={2} height={64} label="Loading your tutors" className="min-w-0 @3xl:col-span-5" />
      </div>
    </div>
  );
}
