"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireCapability } from "../../_lib/access";
import { resubmitSitemaps } from "../../_lib/gsc-admin";

/**
 * Re-submitting a sitemap, from the panel.
 *
 * `"use server"` means this file may export async functions and NOTHING else
 * — no constant, no type, no schema. `page-exports.test.ts` enforces it.
 *
 * The outcome travels back in the query string rather than through a client
 * component, so these boards keep working with JavaScript off and the result
 * of the last submission is a URL somebody can paste into a thread.
 */

const BOARD = "/admin/seo/sitemaps";

export async function resubmitSitemapAction(formData: FormData): Promise<void> {
  // The gate is here and not only on the page: a server action is its own
  // entry point, reachable without ever rendering the page that offers it.
  const ctx = await requireCapability("seo.manage");

  const all = formData.getAll("feedpath").map(String);
  const result = await resubmitSitemaps(ctx, all);

  revalidatePath(BOARD);
  redirect(
    // Slashed: the app has `trailingSlash`, and the bare path costs a 308 hop.
    `${BOARD}/?tone=${result.ok ? "ok" : "bad"}&msg=${encodeURIComponent(
      result.ok ? result.detail : result.error,
    )}`,
  );
}
