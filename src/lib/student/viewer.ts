import { getServerUser } from "@/lib/auth/server";

/**
 * `getServerUser()` for student and parent server actions.
 *
 * The student layout redirects a tutor away, but a server action is a public
 * POST that never runs the layout, so a tutor account could book demos, ask
 * for refunds or pay as a "student" by calling the action directly. A tutor is
 * treated as signed out here. Only an explicit `"tutor"` is refused — null
 * `accountType` is older student and Google sign-ups (see student/layout.tsx).
 */
export async function getStudentUser() {
  const user = await getServerUser();
  return user && user.accountType !== "tutor" ? user : null;
}
