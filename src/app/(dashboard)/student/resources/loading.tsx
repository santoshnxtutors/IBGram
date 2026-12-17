import { PageTitle, Skeleton } from "@/components/student";

/**
 * Resources' own boundary, so opening it never flashes Home's title: the real
 * heading at once, the shelf as soft blocks until the catalogue lands.
 */
export default function Loading() {
  return (
    <div className="flex flex-col gap-7 sm:gap-8">
      <PageTitle eyebrow="Your library" title="Resources" />
      <Skeleton lines={3} height={148} label="Loading your resources" />
    </div>
  );
}
