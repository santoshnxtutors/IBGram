"use client";

import { usePathname } from "next/navigation";

import { GROUPS, onPath, type NavGroup } from "./nav";
import { SubNav } from "./sub-nav";

/**
 * A group's sub-nav, reading the current page from the URL: the Classes strip
 * ("Teaching"), Earnings and Your profile. Work renders `SubNav` itself, with
 * the counts its server page already has.
 */
export function GroupNav({ group, label }: { group: NavGroup["key"]; label: string }) {
  const pathname = usePathname() ?? "";
  const children = GROUPS.find((item) => item.key === group)?.children ?? [];
  const current = children.find((child) => onPath(child.href, pathname))?.href;
  return <SubNav label={label} items={children} current={current} />;
}
