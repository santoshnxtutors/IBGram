import "server-only";

import { applyRevalidationTargets } from "@/lib/cache/revalidation";
import { RESOURCES_TAG } from "@/lib/resources/catalogue";
import { clearOutlineCache } from "@/lib/resources/questions";

import { getStaffContext } from "../_lib/access";
import type { Capability } from "../_lib/capabilities";

/**
 * What every Resources admin action shares: the capability check, the cache
 * refresh after a change, and the one shape of failure. Not a "use server"
 * file, so it can export plain helpers to both action modules.
 */

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export async function staff(capability: Capability) {
  const ctx = await getStaffContext();
  return ctx && ctx.capabilities.has(capability) ? ctx : null;
}

export function refresh(slugs: string[], reason: string) {
  // Course pages keep each course's question outline in memory (questions.ts): a change shows on the next open.
  clearOutlineCache();
  applyRevalidationTargets(
    {
      tags: [RESOURCES_TAG],
      paths: ["/resources", "/student/resources", "/sitemap-resources.xml", ...slugs.map((slug) => `/resources/${slug}`)],
      reason,
    },
    // A narrow tag, and the price on these pages must be the price charged.
    { expireNow: true },
  );
}

export const failed = (error: unknown): { ok: false; error: string } => ({
  ok: false,
  error: error instanceof Error ? error.message.slice(0, 300) : "Something went wrong.",
});
