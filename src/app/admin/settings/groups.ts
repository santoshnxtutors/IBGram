import type { SettingsGroup } from "@/lib/settings/types";

/**
 * The groups the settings page shows, in order: money and operational switches
 * first, the descriptive group after. Here rather than in `SettingsClient.tsx`
 * because the server page counts them too, and a value exported from a
 * "use client" module is only a reference on the server.
 *
 * The `seo` group is stored but not shown. Nothing reads it, and the reader it
 * would need — a site-wide fallback under every public page's metadata — is
 * the one setting where a wrong value (robots: noindex) silently deindexes
 * thousands of statically generated pages. Each page declares its own title,
 * description and robots instead.
 */
export const SHOWN_GROUPS = [
  "cancellation",
  "businessHours",
  "maintenance",
  "retention",
  "site",
] as const satisfies readonly SettingsGroup[];
