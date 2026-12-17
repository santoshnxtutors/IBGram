import NextLink from "next/link";
import type { ComponentProps, ComponentType } from "react";

/**
 * `next/link`, typed to accept `unstable_dynamicOnHover`. The dashboard rails set it so
 * hovering (or touching) a nav item fetches that page's data, and the click lands on a
 * filled page instead of its loading skeleton.
 *
 * The app-router Link reads the prop (next/dist/client/app-dir/link.js), but the public
 * `next/link` types in 16.5 leave it out. This cast is the whole workaround: delete this
 * file and import `next/link` again once the type ships.
 */
export const Link = NextLink as ComponentType<ComponentProps<typeof NextLink> & { unstable_dynamicOnHover?: boolean }>;
