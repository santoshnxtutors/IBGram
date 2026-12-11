import { PageTitle, Section, Skeleton } from "@/components/student";

/** Account while its queries run: the same column as the page, so nothing jumps when it lands. */
export default function Loading() {
  return (
    <div className="flex min-w-0 flex-col gap-7">
      <PageTitle title="Account" lede="Who you are, who can see your record, and what we hold about you." />
      <div className="grid min-w-0 gap-8 lg:grid-cols-[11rem_minmax(0,1fr)]">
        <div aria-hidden className="hidden lg:block" />
        <div className="flex min-w-0 flex-col gap-10">
          <Section label="You">
            <Skeleton lines={1} height={200} label="Loading your account" />
          </Section>
          <Section label="Sign-in and security">
            <Skeleton lines={3} height={64} label="Loading sign-in and security" />
          </Section>
        </div>
      </div>
    </div>
  );
}
