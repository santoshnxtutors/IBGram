import { PageTitle, Skeleton } from "@/components/student";

/** Invoice while its queries run: the title, then a block the size of the sheet so the page does not jump. */
export default function Loading() {
  return (
    <div className="flex flex-col gap-6">
      <PageTitle title="Invoice" lede="Loading this invoice." />
      <Skeleton lines={1} height={480} className="max-w-[46rem]" label="Loading your invoice" />
    </div>
  );
}
