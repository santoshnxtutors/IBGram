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
const PARTICIPANT_UPLOAD_ROOTS = ["chat", "homework", "studio-board"];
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

/**
 * Bot and scraper guard, ahead of every page, RSC payload and API GET.
 *
 * 1. Scraper, SEO-tool, AI-training and HTTP-library user agents get a 403.
 *    So does an empty one. robots.txt tells the polite ones the same thing.
 * 2. Search engines and link previews pass, capped per IP so a scraper
 *    wearing a Googlebot user agent cannot crawl at will.
 * 3. Everyone else is counted per IP. Past the limit a page request gets a
 *    Turnstile check (429 when no keys are set); passing it sets a signed
 *    `ibg_pass` cookie that buys a higher per-browser limit for a day.
 *
 * Inlined like the lists above: the proxy bundle must not import app modules.
 * ponytail: per-process memory counters, so N instances allow N times the limit;
 * move to Cloudflare bot rules when the site goes behind Cloudflare.
 */
const BLOCKED_UA = /curl|wget|python|aiohttp|httpx|scrapy|go-http-client|java\/|okhttp|axios|node-fetch|undici|libwww|php\/|guzzlehttp|httrack|nutch|colly|headlesschrome|phantomjs|puppeteer|playwright|selenium|ahrefs|semrush|mj12bot|dotbot|blexbot|dataforseo|serpstat|petalbot|bytespider|ccbot|gptbot|claudebot|claude-web|anthropic-ai|cohere|diffbot|imagesift|omgili|meta-externalagent|facebookbot|amazonbot|timpibot|seekport|zoominfo|screaming frog|sitebulb|megaindex|barkrowler|magpie-crawler|velenpublic|scrapinghub|zyte|apify|crawler4j|heritrix|archive\.org_bot|ia_archiver|mauibot|linkdex|spbot|rogerbot|netcraft|censys|zgrab|masscan|nmap|nikto|sqlmap|wpscan|nuclei|feroxbuster|gobuster|dirbuster|ffuf/i;
const GOOD_BOT_UA = /googlebot|google-inspectiontool|storebot-google|adsbot-google|mediapartners-google|apis-google|feedfetcher-google|googleother|bingbot|msnbot|bingpreview|adidxbot|duckduckbot|applebot|yandexbot|oai-searchbot|chatgpt-user|perplexitybot|perplexity-user|claude-searchbot|claude-user|facebookexternalhit|twitterbot|linkedinbot|whatsapp|slackbot|telegrambot|discordbot|pinterestbot|redditbot|uptimerobot|chrome-lighthouse/i;
// Per IP. Generous on purpose: offices, schools and Indian mobile carriers (CGNAT)
// put many people behind one address, and the first live version (60 pages, and
// every background /admin/api/ GET counted as a page) locked staff out of the site.
const PER_MINUTE = { page: 120, sub: 3000, passPage: 240, passSub: 3000, goodBot: 600 };
export const PASS_COOKIE = "ibg_pass";
export const PASS_TTL_S = 24 * 60 * 60;
const hits = new Map<string, { count: number; resetAt: number }>();

function overLimit(key: string, limit: number): boolean {
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || entry.resetAt < now) {
    if (hits.size > 50_000) hits.clear();
    hits.set(key, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  return ++entry.count > limit;
}

function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** HMAC of the pass cookie. The route that sets it imports this, so the two cannot drift. */
export async function passSignature(exp: number, ua: string): Promise<string | null> {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) return null;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`ibg-pass.${exp}.${ua}`)));
  return btoa(String.fromCharCode(...sig)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function validPass(request: NextRequest, ua: string): Promise<string | null> {
  const raw = request.cookies.get(PASS_COOKIE)?.value ?? "";
  const [expText, sig] = raw.split(".");
  const exp = Number(expText);
  if (!sig || !Number.isFinite(exp) || exp * 1000 < Date.now()) return null;
  const expected = await passSignature(exp, ua);
  return expected && sameString(expected, sig) ? raw : null;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function refuse(status: 403 | 429, body: string, type = "text/plain; charset=utf-8") {
  return new NextResponse(body, {
    status,
    headers: { "Content-Type": type, "Cache-Control": "no-store", "X-Robots-Tag": "noindex", ...(status === 429 ? { "Retry-After": "60" } : {}) },
  });
}

/** No inline script, so the site CSP needs nothing new: Turnstile fills a hidden field in a plain form. */
function challenge(returnTo: string) {
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim();
  if (!siteKey || !process.env.TURNSTILE_SECRET_KEY?.trim()) return refuse(429, "Too many requests. Please wait a minute and try again.");
  return refuse(
    429,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Quick check | IBGram</title><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script><style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f6f7f9;color:#0b1f3a}main{max-width:420px;padding:32px;text-align:center}button{margin-top:16px;padding:10px 22px;border:0;border-radius:8px;background:#0b1f3a;color:#fff;font-size:15px;cursor:pointer}</style></head><body><main><h1>Quick check</h1><p>We saw a lot of requests from your network. Confirm you are a person and you will go straight back to the page.</p><form method="post" action="/api/bot-check/"><input type="hidden" name="returnTo" value="${escapeHtml(returnTo)}"><div class="cf-turnstile" data-sitekey="${escapeHtml(siteKey)}"></div><button type="submit">Continue</button></form></main></body></html>`,
    "text/html; charset=utf-8",
  );
}

async function botGuard(request: NextRequest): Promise<NextResponse | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  // Both headers absent = a request straight to the app port, which binds to
  // 127.0.0.1 only (ecosystem.config.js): deploy probes, revalidation, local dev.
  const ip = request.headers.get("x-real-ip")?.trim() || request.headers.get("x-forwarded-for")?.split(",").pop()?.trim() || "";
  if (!ip || ip === "127.0.0.1" || ip === "::1") return null;
  const checkKey = process.env.REVALIDATION_SECRET?.trim();
  const sentKey = request.headers.get("x-ibgram-check") ?? "";
  if (checkKey && checkKey.length >= 16 && sameString(sentKey, checkKey)) return null;

  const ua = request.headers.get("user-agent")?.trim() ?? "";
  // Good bots first: Facebook's preview agent carries ".php" in its URL.
  if (GOOD_BOT_UA.test(ua)) return overLimit(`bot:${ip}`, PER_MINUTE.goodBot) ? refuse(429, "Too many requests") : null;
  if (!ua || BLOCKED_UA.test(ua)) return refuse(403, "Forbidden");

  const { pathname, search } = request.nextUrl;
  // Staff-only, and nothing to scrape behind the sign-in: the UA check above is enough.
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return null;
  // A page view: a browser navigation (Sec-Fetch-Dest: document) or a client that
  // sends no Sec-Fetch headers at all, as scrapers do. Not the RSC payloads, API
  // calls (/api/ and /admin/api/), fetches and files a page pulls in after it.
  const dest = request.headers.get("sec-fetch-dest");
  const isPage =
    (!dest || dest === "document") && !request.headers.has("rsc") && !pathname.includes("/api/") && !/\.[a-z0-9]+$/i.test(pathname);
  if (!overLimit(`${isPage ? "page" : "sub"}:${ip}`, isPage ? PER_MINUTE.page : PER_MINUTE.sub)) return null;

  const pass = await validPass(request, ua);
  if (pass) {
    if (!overLimit(`pass-${isPage ? "page" : "sub"}:${pass}`, isPage ? PER_MINUTE.passPage : PER_MINUTE.passSub)) return null;
    return refuse(429, "Too many requests");
  }
  return isPage ? challenge(`${pathname}${search}`) : refuse(429, "Too many requests");
}

export async function proxy(request: NextRequest) {
  return (await botGuard(request)) ?? route(request);
}

function route(request: NextRequest) {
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
    // G11: upload files, which the bot-guard entry below skips by extension.
    "/uploads/:path*",
    // The dashboard, so the layout can send a signed-out visitor back where they
    // were. Tutor SECTIONS only: /tutor/<slug>/ is the public profile. Keep this
    // list equal to TUTOR_SECTIONS above (a test enforces it).
    "/student/:path*",
    "/studio/:path*",
    "/tutor",
    "/tutor/:section(attendance|availability|earnings|homework|invoices|jobs|library|messages|notes|payouts|plan|policy|profile|proposals|requests|reviews|schedule|settings|standing|students|verification|work)/:path*",
    // The bot guard: every page and API path, minus build assets and the
    // static files a page loads (robots.txt and sitemaps stay open to all).
    "/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:png|jpe?g|gif|webp|avif|svg|ico|css|js|woff2?|ttf|otf|txt|xml|map|webmanifest|mp4|webm|pdf)$).*)",
  ],
};
