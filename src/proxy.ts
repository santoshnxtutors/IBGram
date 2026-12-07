import { NextResponse, type NextRequest } from "next/server";
import { PATHNAME_HEADER } from "@/lib/return-to";

/**
 * The dashboard's own routes: every one a signed-out visitor is sent away from
 * and should come back to.
 *
 * `/tutor/<slug>/` is ALSO the public tutor profile — `(marketing)/tutor/[slug]`,
 * one of thousands of SEO pages — so `/tutor/*` as a whole must not reach this
 * proxy. The dashboard's sections are named instead. The matcher at the bottom
 * repeats the same list because Next requires a literal there, and
 * src/lib/__tests__/proxy-dashboard.test.ts pins the two to each other and to
 * the folders on disk, so a new section cannot be forgotten silently.
 */
export const TUTOR_SECTIONS = "attendance|availability|earnings|homework|invoices|jobs|library|messages|notes|payouts|plan|policy|profile|proposals|requests|reviews|schedule|settings|standing|students|verification|work";
const DASHBOARD_PATH = new RegExp(`^/(?:student|studio)(?:/|$)|^/tutor(?:/(?:${TUTOR_SECTIONS})(?:/|$)|/?$)`);

/**
 * Inlined, not imported, and that is deliberate.
 *
 * This file compiles for the **Edge runtime**, as its own bundle. Importing
 * `@/lib/uploads-privacy` here — a pure module with no imports of its own —
 * made the proxy compile never finish: `Compiling proxy ...` with the process
 * at zero CPU, then a restart, then the same on the next route. The dev server
 * never served a request again.
 *
 * Two string literals are not worth an Edge bundle. `uploads-privacy.ts`
 * remains the single source of truth for every Node-side caller; the test in
 * `src/app/api/media/[...path]/__tests__/route.test.ts` asserts these copies
 * match it, so they cannot drift.
 */
const PRIVATE_UPLOAD_ROOTS = ["tutor-applications", "job-applications"];
/**
 * `PARTICIPANT_UPLOAD_ROOTS`, inlined for the same reason. Chat files and
 * homework are stored under public/uploads too, and served from there they
 * skip the check of who is asking, and get typed by their extension, so a
 * stored .shtml attachment would run as a page on our origin.
 */
const PARTICIPANT_UPLOAD_ROOTS = ["chat", "homework"];
/**
 * Upload types a browser runs as a page. Served statically they would keep
 * that type on our origin; the handler downloads them instead (an SVG in a
 * sandbox). Uploads refuse them now, so this is for any stored before.
 */
const PAGE_TYPE = /\.(svgz?|html?|shtml|xhtml|xht|xml)$/i;

// Static, in-process Gurgaon→Gurugram fallback redirects so a cold proxy
// (with no DB / cache yet) still serves canonical Gurugram URLs. The full
// RedirectRule table is consulted server-side via metadata generators and
// admin-driven cache invalidation; proxy only handles the highest-volume
// alias collisions to avoid 404s for Gurgaon search traffic.
const STATIC_ALIAS_REDIRECTS: Array<{ from: RegExp; to: (m: RegExpMatchArray) => string }> = [
  { from: /^\/ib-tutors\/gurgaon(\/.*)?$/i, to: (m) => `/ib-tutors/gurugram${m[1] ?? "/"}` },
  { from: /^\/igcse-tutors\/gurgaon(\/.*)?$/i, to: (m) => `/igcse-tutors/gurugram${m[1] ?? "/"}` },
  { from: /^\/igcse-pages\/gurgaon(\/.*)?$/i, to: (m) => `/igcse-pages/gurugram${m[1] ?? "/"}` },
];

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  /**
   * G11: close the static door on private uploads.
   *
   * `UPLOAD_DIR` is `public/uploads`, so every uploaded file is ALSO a static
   * asset — and Next serves `public/` BEFORE any route handler. Gating
   * `/api/media` therefore closed only one of the two ways in: a tutor's CV
   * was equally readable at `/uploads/tutor-applications/resumes/<name>`, with
   * no authentication and no handler able to intervene.
   *
   * This proxy is the only layer that runs ahead of static serving, so it is
   * the only place that door can be closed without moving the files — and the
   * files live on the production server, not in this checkout, so moving them
   * is an operator step rather than something a deploy can do.
   *
   * **A rewrite, not a 404.** Twenty-nine `JobApplication` rows carry a stored
   * `/uploads/...` URL, and the admin console links to them. Rewriting sends
   * the request to the handler that now authenticates it: staff still see the
   * document, a stranger gets the same 404 they would get for a file that does
   * not exist, and no existing link breaks.
   *
   * This is defence in depth, not the fix. While the bytes sit inside
   * `public/`, anything serving that directory outside Next still hands them
   * over — `scripts/uploads/make-private.ts` is what actually moves them.
   */
  if (pathname.startsWith("/uploads/")) {
    /**
     * Decode before deciding. Splitting the raw pathname was an
     * unauthenticated disclosure bug: `%2D` is `-`, so
     * `/uploads/tutor%2Dapplications/...` produced a first segment of
     * `tutor%2Dapplications`, matched nothing, and fell through to be served
     * statically — in production only, because Next's decoded-path fallback
     * is gated on `!dev`.
     *
     * A malformed escape fails closed: it is treated as private and sent to
     * the authenticated handler.
     */
    let decoded = pathname;
    let undecodable = false;
    try {
      decoded = decodeURIComponent(pathname).split("\\").join("/");
    } catch {
      undecodable = true;
    }
    const root = decoded.split("/")[2] ?? "";
    const gated = PRIVATE_UPLOAD_ROOTS.includes(root) || PARTICIPANT_UPLOAD_ROOTS.includes(root);
    if (undecodable || gated || PAGE_TYPE.test(decoded)) {
      const url = request.nextUrl.clone();
      url.pathname = `/api/media${pathname.slice("/uploads".length)}`;
      return NextResponse.rewrite(url);
    }
  }

  // Signed-in students and tutors live in their dashboard; /dashboard/ resolves which one.
  // `?site` is the dashboards' own "Back to the site" — an explicit ask for the
  // public home. Without it that link bounced straight back to the dashboard.
  if (pathname === "/" && request.cookies.has("ibgram_session") && !request.nextUrl.searchParams.has("site")) {
    const toDashboard = NextResponse.redirect(new URL("/dashboard/", request.url));
    // "/" is also the cached public homepage. A shared cache (Cloudflare, nginx) that kept
    // this redirect would send every anonymous visitor to the dashboard's sign-in.
    toDashboard.headers.set("Cache-Control", "private, no-store");
    return toDashboard;
  }

  for (const rule of STATIC_ALIAS_REDIRECTS) {
    const match = pathname.match(rule.from);
    if (match) {
      const url = request.nextUrl.clone();
      url.pathname = rule.to(match);
      url.search = search;
      return NextResponse.redirect(url, 301);
    }
  }

  /**
   * Tell the dashboard layout where the visitor was going.
   *
   * A server layout is never handed the URL, so the (dashboard) layout's
   * "signed out -> /login/" redirect could not say where to come back to, and
   * every deep link — an emailed lesson, a "?child=" view, a thread — landed on
   * the dashboard home after sign-in instead. The layout reads this header and
   * puts it in `?returnTo=`, which the login page guards with safeReturnTo().
   */
  if (DASHBOARD_PATH.test(pathname)) {
    const headers = new Headers(request.headers);
    headers.set(PATHNAME_HEADER, `${pathname}${search}`);
    return NextResponse.next({ request: { headers } });
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/",
    "/ib-tutors/:path*",
    "/igcse-tutors/:path*",
    "/igcse-pages/:path*",
    // G11. Narrow on purpose: this app serves 9,556 static pages and the proxy
    // runs on every matched request, so the cost stays with upload requests.
    "/uploads/:path*",
    // The dashboard, so the layout can send a signed-out visitor back where they
    // were. Tutor SECTIONS only: /tutor/<slug>/ is the public profile. Keep this
    // list equal to TUTOR_SECTIONS above (a test enforces it).
    "/student/:path*",
    "/studio/:path*",
    "/tutor",
    "/tutor/:section(attendance|availability|earnings|homework|invoices|jobs|library|messages|notes|payouts|plan|policy|profile|proposals|requests|reviews|schedule|settings|standing|students|verification|work)/:path*",
  ],
};
