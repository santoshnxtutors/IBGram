/**
 * What a tutor page shows while its server reads run: the real title, the
 * group's sub-nav in place, and panels the height of the real content, so
 * moving between pages never flashes another page's skeleton (every route has
 * its own loading.tsx for that reason) and nothing jumps when data lands.
 */
import { PageTitle } from "./chrome";
import { GroupNav } from "./group-nav";
import type { NavGroup } from "./nav";
import { Skeleton } from "./states";

const NAV_LABEL: Partial<Record<NavGroup["key"], string>> = {
  classes: "Teaching",
  work: "Work supply",
  earnings: "Earnings sections",
  profile: "Profile sections",
};

export function PageLoading({
  title,
  group,
  rows = 4,
  height = 72,
}: {
  title: string;
  group?: NavGroup["key"];
  rows?: number;
  height?: number;
}) {
  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle title={title}>
        {group && NAV_LABEL[group] ? <GroupNav group={group} label={NAV_LABEL[group]!} /> : null}
      </PageTitle>
      <Skeleton lines={1} height={96} label={`Loading ${title.toLowerCase()}`} />
      <Skeleton lines={rows} height={height} label="Loading" />
    </div>
  );
}
