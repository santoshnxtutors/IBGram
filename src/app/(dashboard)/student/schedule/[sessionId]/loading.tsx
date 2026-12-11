import { PageTitle, Skeleton } from "@/components/student";

/**
 * One class's record while it loads: its own title and reading width, rather
 * than the Classes week skeleton it would otherwise inherit from schedule/.
 */
export default function Loading() {
  return (
    <div className="flex max-w-[68ch] flex-col gap-7">
      <PageTitle title="What we covered" lede="Loading this class." />
      <Skeleton lines={3} height={120} label="Loading what we covered" />
    </div>
  );
}
