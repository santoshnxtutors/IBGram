import { redirect } from "next/navigation";

/**
 * Settings folded into Account.
 *
 * studentplan.md §5 gives the student six destinations and puts "security"
 * inside Account, not beside it. Two doors onto the same account under two
 * names is the kind of thing that makes a person check both to find one
 * setting.
 *
 * Kept as a redirect rather than deleted: this path is in browser histories,
 * in bookmarks and in at least one transactional email. A 404 on a route that
 * worked yesterday is a support ticket; a redirect is nothing.
 */
export default function StudentSettingsPage() {
  redirect("/student/account");
}
