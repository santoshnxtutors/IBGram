/**
 * Which User row the seed treats as the admin, decided without the database.
 *
 * The seed used to upsert by ADMIN_EMAIL alone. Changing the owner's email
 * (ibgramnxtutor@gmail.com -> ibgram24@gmail.com) then made it CREATE a second
 * user carrying the same ADMIN_USERNAME, which `username @unique` rejects. The
 * deploy runs the seed under `set -e` after PM2 has already been stopped, so
 * that is an outage, not a red build.
 *
 * The ADMIN_USERNAME row is the admin that already exists, so it wins. When a
 * DIFFERENT account already holds the new email, moving the email onto the
 * admin would break `email @unique` instead; the admin keeps its old email and
 * the seed says so rather than failing. That other account is never promoted.
 */
type Found = { id: string } | null;

export type AdminSeedPlan = { action: "create" } | { action: "update"; id: string; setEmail: boolean };

export function planAdminSeed(byEmail: Found, byUsername: Found): AdminSeedPlan {
  if (byUsername) {
    return { action: "update", id: byUsername.id, setEmail: !byEmail || byEmail.id === byUsername.id };
  }
  if (byEmail) return { action: "update", id: byEmail.id, setEmail: true };
  return { action: "create" };
}
