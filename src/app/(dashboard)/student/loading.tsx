import { PageTitle, Skeleton, SplitColumns } from "@/components/student";

/**
 * Home while its queries run: the next-class card and the rail beside it, at
 * their real heights so the page does not jump when the data lands.
 */
export default function Loading() {
  return (
    <div className="flex flex-col gap-7">
      <PageTitle title="Home" lede="Loading your next class and what needs you." />
      <SplitColumns
        work={<Skeleton lines={1} height={220} label="Loading your next class" />}
        status={<Skeleton lines={3} height={72} label="Loading what needs you" />}
      />
    </div>
  );
}
