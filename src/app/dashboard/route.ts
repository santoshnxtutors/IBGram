import { AuthUnavailableError, getServerUser } from "@/lib/auth/server";
import { dashboardPathForUser } from "@/lib/auth/types";

export const dynamic = "force-dynamic";

/**
 * A path, never `new URL(path, request.url)`: behind nginx a route handler's
 * request.url is the app's own address, and that sent signed-in visitors of the
 * homepage to https://localhost:3005/student/. The browser keeps its own host.
 */
const go = (path: string, headers: Record<string, string> = {}) =>
  new Response(null, { status: 302, headers: { location: path, "cache-control": "private, no-store", ...headers } });

/**
 * /dashboard/ -> the signed-in user's own dashboard. The proxy sends signed-in
 * visitors of the homepage here. A stale session cookie is cleared and the visitor
 * goes back to the homepage, so a dead cookie can never cause a redirect loop.
 */
export async function GET() {
  let user;
  try {
    user = await getServerUser();
  } catch (error) {
    // Auth backend down: the session is unknown, so keep the cookie and show the homepage.
    if (error instanceof AuthUnavailableError) return go("/?site=1");
    throw error;
  }
  if (user) return go(`${dashboardPathForUser(user)}/`);

  const domain = process.env.COOKIE_DOMAIN?.trim();
  return go("/", { "set-cookie": `ibgram_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${domain ? `; Domain=${domain}` : ""}` });
}
