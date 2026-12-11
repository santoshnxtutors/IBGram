import { PageTitle, Skeleton } from "@/components/student";

/**
 * Home while its queries run, block for block in Home's own grid (§6, §9):
 * up next (navy, like the ticket it stands in for) beside the week, needs you
 * beside the shelf, then your tutors — so nothing jumps when the data lands.
 */
export default function Loading() {
  return (
    <div className="@container flex flex-col gap-7 sm:gap-8">
      <PageTitle title="Home" />
      <div className="grid gap-7 @3xl:grid-cols-12 @3xl:gap-6">
        <Skeleton
          hero
          lines={1}
          height={248}
          label="Loading your next class"
          className="min-w-0 @3xl:col-span-8 @3xl:col-start-1 @3xl:row-start-1"
        />
        <Skeleton
          lines={3}
          height={64}
          label="Loading what needs you"
          className="min-w-0 @3xl:col-span-7 @3xl:col-start-1 @3xl:row-start-2"
        />
        <Skeleton
          lines={1}
          height={248}
          label="Loading your week"
          className="min-w-0 @3xl:col-span-4 @3xl:col-start-9 @3xl:row-start-1"
        />
        <Skeleton
          lines={1}
          height={220}
          label="Loading your subjects"
          className="min-w-0 @3xl:col-span-5 @3xl:col-start-8 @3xl:row-start-2"
        />
        <Skeleton
          lines={1}
          height={76}
          label="Loading your tutors"
          className="min-w-0 @3xl:col-span-12 @3xl:row-start-3"
        />
      </div>
    </div>
  );
}
