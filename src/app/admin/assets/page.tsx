import { redirect } from "next/navigation";

/**
 * The old media page. /admin/media does everything it did (upload, alt text,
 * delete) and also shows usage, weight and orphans, so this address only
 * forwards there: two live media libraries meant two places to delete from.
 */
export default function LegacyAssetsPage() {
  redirect("/admin/media");
}
