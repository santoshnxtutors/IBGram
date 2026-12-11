import { PageTitle, Section, Skeleton } from "@/components/student";

/**
 * IA / EE documents while they load: the page's own title and card grid, rather
 * than the Classes week skeleton it would otherwise inherit from schedule/.
 */
export default function Loading() {
  return (
    <div className="flex flex-col gap-7">
      <PageTitle
        title="IA / EE documents"
        lede="Read your drafts between lessons. Every version your tutor saves is kept."
      />
      <Section label="Your documents">
        <Skeleton
          lines={3}
          height={112}
          className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3"
          label="Loading your documents"
        />
      </Section>
    </div>
  );
}
