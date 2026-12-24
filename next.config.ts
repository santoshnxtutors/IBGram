import type { NextConfig } from "next";
import { gurgaonSeoExpansionMeta } from "./src/lib/gurgaon-seo/pages-data-expansion";
import { legacyRedirects } from "./src/lib/seo/legacy-redirects";

// Only the 500-page Gurgaon expansion moved from /<slug>/ to /gurgaon/<slug>/ (2026-09-13).
//
// As a few alternation rules, not one rule per slug. Next tests every redirect,
// one awaited matcher each, on every request it serves, static files included,
// before it looks at the file system: 500 rules here were 500 of those per
// request. A rule's built regex must stay under Next's 4,096 characters, so the
// slugs are packed into chunks of ~3,800 (8 rules today).
function slugAlternations(slugs: string[], maxLength = 3800): string[] {
  const chunks: string[] = [];
  for (const slug of slugs.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))) {
    const last = chunks.length - 1;
    if (last >= 0 && chunks[last].length + slug.length + 1 <= maxLength) chunks[last] += `|${slug}`;
    else chunks.push(slug);
  }
  return chunks;
}

const gurgaonLocalityRedirects = slugAlternations(gurgaonSeoExpansionMeta.map((meta) => meta.slug)).map((slugs) => ({
  source: `/:slug(${slugs})/`,
  destination: "/gurgaon/:slug/",
  permanent: true,
}));



const nextConfig: NextConfig = {
  // `next build` clears the dist dir on start, so building while `next dev` is
  // serving from the same folder kills the dev server mid-request. Setting
  // NEXT_DIST_DIR (see the `build:isolated` script) gives a build its own folder.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  poweredByHeader: false,
  compress: true,
  trailingSlash: true,
  // Keep Prisma OUT of the Turbopack/webpack bundle. When bundled, Turbopack
  // emits a content-hashed module name (e.g. "@prisma/client-2c3a283f...")
  serverExternalPackages: ["@prisma/client", "prisma", ".prisma/client"],
  /**
   * No type check inside `next build`. That check uses the root tsconfig.json,
   * which spans every file in the repo including ~400 MB of generated SEO data,
   * and it runs out of memory ("Running TypeScript ..." then the runner dies).
   * CI type-checks the app with the bounded tsconfig.ci.json instead, and
   * `npm run typecheck` covers the admin console locally.
   */
  typescript: { ignoreBuildErrors: true },
  experimental: {
    /**
     * Compile in a separate worker process that exits before page data is
     * collected and pages are pre-rendered. Next does this by default, but
     * turns it OFF whenever `webpack` below is customised (it is, for dev file
     * watching only). Without it, the whole compiler stayed in the main
     * process's memory through static generation: on a 15 GB CI runner the
     * build compiled in ~5 min and was then killed for memory every time.
     */
    webpackBuildWorker: true,
    /**
     * Server bundles are not minified. Nobody downloads them, so minification
     * buys nothing there, and minifying the ~190 MB of SEO content embedded
     * in them was the most memory-hungry part of the compile: on a 15 GB CI
     * runner it fit three times in ~5 min and the fourth time thrashed in
     * swap until the runner was lost. Browser bundles are still minified.
     */
    serverMinification: false,
    /**
     * How much of a request body the proxy buffers before the route sees it.
     *
     * The proxy runs on /studio/, /student/ and the tutor's sections, and Next
     * clones every body it passes so both can read it, keeping only the first
     * 10 MB by default and silently dropping the rest. Chat attachments are
     * allowed up to 25 MB (ATTACHMENT_MAX_BYTES), so a 12 MB PDF sent in the
     * class chat arrived cut short and was refused as "Choose a file to send."
     * 26 MB is that limit plus the form's envelope; only large uploads ever
     * use it, and the routes still enforce their own limits on the bytes.
     */
    proxyClientMaxBodySize: "26mb",
    optimizePackageImports: ["lucide-react", "recharts", "framer-motion"],
    serverComponentsHmrCache: true,
    /**
     * How many workers collect page data and pre-render.
     *
     * Next defaults to one per core. On a 12-core laptop that is eleven
     * processes each loading an app whose `src/` is 413 MB, on top of the
     * build's own multi-gigabyte heap — enough to exhaust 15 GB of RAM, swap
     * to the page file and freeze the machine. It reads as the build hanging;
     * it is the build not fitting.
     *
     * `scripts/build-isolated.mjs` sets this from the memory actually free at
     * launch. Undefined when unset, so CI and `next dev` keep Next's default.
     */
    cpus: process.env.NEXT_BUILD_CPUS ? Number(process.env.NEXT_BUILD_CPUS) : undefined,
    /**
     * Lower webpack's peak memory during `next build`, at a little CPU cost.
     * Opt-in by env: CI sets it (its runner has 16 GB and no headroom); a local
     * build keeps Next's default.
     */
    ...(process.env.NEXT_WEBPACK_MEMORY_OPTIMIZATIONS === "1" ? { webpackMemoryOptimizations: true } : {}),
    /**
     * Answer an RSC request only at its `_rsc` cache-busting URL.
     *
     * Off by default on stable builds, so a request for /x/ carrying an `RSC: 1`
     * header got the flight payload under the page's own URL, told apart only by
     * `Vary`, which Cloudflare ignores: one such request could cache a page's
     * HTML URL as raw RSC for everyone. With this on, Next redirects it to the
     * hashed `_rsc` URL instead, so HTML and RSC never share a cache key.
     */
    validateRSCRequestHeaders: true,
  },

  // --- dev-server weight -----------------------------------------------------
  // src/ is ~413 MB, almost all of it generated SEO data (uae-seo 150 MB,
  // mumbai-seo 78 MB, generated-pages 69 MB, india-cities 54 MB). Those files
  // only ever change when a script rewrites them, so watching them costs a lot
  // of CPU on Windows and buys nothing. Ignoring them is what stops the machine
  // churning; a script run still requires a dev-server restart to be picked up.
  webpack: (config, { dev }) => {
    if (dev) {
      config.watchOptions = {
        ...config.watchOptions,
        aggregateTimeout: 300,
        ignored: [
          "**/node_modules/**",
          "**/.git/**",
          "**/.next/**",
          "**/src/lib/uae-seo/pages/**",
          "**/src/lib/mumbai-seo/pages/**",
          "**/src/lib/generated-pages/pages/**",
          "**/src/lib/india-cities/cities/**",
          "**/src/lib/gurgaon-seo/content/**",
          "**/src/lib/gurgaon-keywords/**",
          "**/src/lib/country-seo/countries/**",
          "**/src/lib/igcse-subjects/subjects/**",
          "**/src/lib/tutor-jobs-seo/pages/**",
          "**/src/lib/seo/city-pages-data/**",
        ],
      };
    }
    return config;
  },
  images: {
    // One format. With two, /_next/image picks by the Accept header and sends
    // `Vary: Accept`, which Cloudflare ignores: whichever browser asked first
    // would set the format for everyone (AVIF to browsers that cannot decode
    // it). AVIF is also the slowest encode on the cores serving the site.
    formats: ["image/webp"],
    minimumCacheTTL: 31536000,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
      {
        protocol: "https",
        hostname: "randomuser.me",
      },
      // Tutors who sign up with Google get an lh3.googleusercontent.com avatar. The CSP
      // already allows these hosts for img-src; remotePatterns did not, so next/image threw
      // and every page rendering such a tutor returned a 500 rather than a missing picture.
      {
        protocol: "https",
        hostname: "*.googleusercontent.com",
      },
      {
        protocol: "https",
        hostname: "res.cloudinary.com",
      },
    ],
  },


  // One-hop 301s for dead URLs that still earn Google impressions (GSC "Not found (404)").


  async redirects() {
    return [
      ...gurgaonLocalityRedirects,
      ...legacyRedirects,
      { source: "/blog/choose-right-ib-tutor/", destination: "/blog/how-to-choose-ib-tutor-gurgaon/", permanent: true },
      { source: "/blog/how-to-score-a-7-ib-math-aa-hl/", destination: "/blog/how-to-score-7-ib-math-aa-hl/", permanent: true },
      { source: "/blog/igcse-science-study-tips-physics-chemistry-biology/", destination: "/blog/igcse-science-tutoring-guide/", permanent: true },
      { source: "/blog/igcse-subject-choices-how-to-pick-right-subjects/", destination: "/igcse/", permanent: true },
      { source: "/ib-tutors/gurugram/subjects/math-aa/", destination: "/ib-tutors/gurugram/math-aa-hl/", permanent: true },
      { source: "/ib-tutors/gurugram/subjects/math-ai/", destination: "/ib-tutors/gurugram/math-ai-hl/", permanent: true },
      { source: "/ib-tutors/gurugram/subjects/:subject(chemistry|economics|physics)/", destination: "/ib-tutors/gurugram/:subject/", permanent: true },
      { source: "/ib-tutors/gurugram/subjects/:rest*", destination: "/ib-tutors/gurugram/", permanent: true },
      // Same place listed under two taxonomies with identical titles; keep the specific one.
      { source: "/igcse-tutors/gurugram/areas/nirvana-country/", destination: "/igcse-tutors/gurugram/societies/nirvana-country/", permanent: true },
      { source: "/igcse-tutors/gurugram/areas/sector-57/", destination: "/igcse-tutors/gurugram/sectors/sector-57/", permanent: true },
      // MYP/CP/DP/PYP are IB programmes, not IGCSE ones. The /courses/igcse/
      // copies rendered noindex, sat outside the sitemap and duplicated the IB
      // originals. One hop to the real page instead.
      { source: "/courses/igcse/myp/", destination: "/courses/ib/myp/", permanent: true },
      { source: "/courses/igcse/cp/", destination: "/courses/ib/cp/", permanent: true },
      { source: "/courses/igcse/dp/", destination: "/courses/ib/dp/", permanent: true },
      { source: "/courses/igcse/pyp/", destination: "/courses/ib/pyp/", permanent: true },
      // "individuals" and "individuals-and-societies" are the same subject under
      // two slugs; Google already picked the long one as canonical for IGCSE.
      { source: "/courses/ib/individuals/", destination: "/courses/ib/individuals-and-societies/", permanent: true },
      { source: "/courses/igcse/individuals/", destination: "/courses/igcse/individuals-and-societies/", permanent: true },
      // Duplicate of /blog/how-to-score-7-ib-math-aa-hl/, previously kept alive
      // under a noindex tag. Fold it into the canonical post.
      { source: "/blog/how-to-score-a-7-in-ib-maths-aa-hl-step-by-step-strategy/", destination: "/blog/how-to-score-7-ib-math-aa-hl/", permanent: true },
      { source: "/tutor-profile/8403/", destination: "/tutors/", permanent: true },
      { source: "/tutor-profile/ck-gaurav-ib-igcse-maths-tutor/", destination: "/tutors/", permanent: true },
      // The six low-price starter products are retired (owner, 23 Dec 2026): each one goes to the full
      // course that now covers it, or to the shop where there is no course yet.
      { source: "/resources/ib-maths-aa-sl-mock-paper-1/:rest*", destination: "/resources/dp-maths-aa-sl/", permanent: true },
      { source: "/resources/myp-maths-quadratics-question-bank/:rest*", destination: "/resources/myp-extended-maths-4-5/", permanent: true },
      {
        source: "/resources/:slug(ib-igcse-algebra-practice-test|igcse-maths-0580-paper-2-mock|ib-maths-ia-toolkit|ib-igcse-revision-planner)/:rest*",
        destination: "/resources/",
        permanent: true,
      },
      // The All-Access Pass is no longer sold (owner, 24 Dec 2026): the Family Pass replaced it. Holders
      // keep their access ("all"); only the sales page moves. /student/resources/all-access-pass/ is untouched.
      { source: "/resources/all-access-pass/:rest*", destination: "/resources/family-pass/", permanent: true },
    ];
  },
  async headers() {
    const isProd = process.env.NODE_ENV === "production";
    // In dev (http://localhost) we cannot send `upgrade-insecure-requests` —
    // that directive auto-upgrades every fetch() to https:// which the dev
    // server doesn't serve, causing "Failed to fetch" on every admin write.
    // Also widen `connect-src` to localhost variants so devtools / sourcemaps
    // / HMR don't get blocked.
    // Live class engine (Jitsi) needs its embed script + iframe allowed.
    // Razorpay checkout (/payment): SDK script plus its modal iframes. `frame-src https:` is deliberate -
    // 3-D Secure sends the card holder to their own bank's page inside that iframe, and those domains
    // are unbounded, so a fixed allow-list silently kills card payments.
    // Cloudflare Turnstile (signup): its script loads from challenges.cloudflare.com. Without it in
    // script-src the widget never renders, no token is sent, and once TURNSTILE_SECRET_KEY is set the
    // backend rejects every signup. Its iframe and calls are already covered by https: below.
    //
    // script-src-attr 'none' (Dec 2026): no inline event-handler ATTRIBUTES (`<img onerror=...>`),
    // the usual payload of an HTML injection. Inline <script> elements still run, under
    // script-src. Checked before adding: React attaches handlers with addEventListener, and
    // neither our built chunks nor Razorpay's checkout.js, gtag.js, Turnstile's api.js or
    // Jitsi's external_api.js set an on* attribute. Browsers without script-src-attr fall
    // back to script-src, i.e. today's behaviour.
    //
    // Deliberately NOT tightened, because each would break something live:
    //   'unsafe-eval'   Excalidraw's font subsetting (harfbuzz/woff2, Emscripten embind) builds
    //                   functions with Function() when the board exports or copies an image,
    //                   and JSXGraph feature-detects ES6 the same way.
    //   'unsafe-inline' Next's own bootstrap and RSC payload are inline scripts. Nonces would
    //                   force every page to render per request, including the ~9,500
    //                   prerendered SEO pages, and proxy.ts deliberately matches only a few paths.
    //   font-src https://esm.sh  Excalidraw adds esm.sh as a fallback source to every font it
    //                   creates, and Chrome checks CSP when the face is created, not when it loads:
    //                   blocked, that was 230 console errors each time the board opened. The fonts
    //                   are served from /excalidraw/ (scripts/copy-excalidraw-fonts.mjs), so esm.sh
    //                   is fetched only if those files are missing (measured 9 Dec: 0 requests).
    //   connect-src https: wss:  LiveKit's host and region endpoints, Razorpay, and GA/Ads
    //                   collection hosts (country Google domains included) are open-ended sets;
    //                   a fixed list silently drops classes or payments when one changes.
    const csp = isProd
      ? "default-src 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline' https://www.googletagmanager.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://www.google.com https://meet.jit.si https://checkout.razorpay.com https://challenges.cloudflare.com; script-src-attr 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https://www.google.com https://www.google.co.in https://googleads.g.doubleclick.net https://www.googleadservices.com https://*.googleusercontent.com https://images.unsplash.com https://randomuser.me https://api.qrserver.com https://res.cloudinary.com https://www.googletagmanager.com https://www.google-analytics.com; font-src 'self' https://esm.sh; connect-src 'self' https: wss:; frame-src 'self' https:; object-src 'none'; base-uri 'self'; form-action 'self' https://*.razorpay.com; frame-ancestors 'none'; upgrade-insecure-requests;"
      : "default-src 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline' https://www.googletagmanager.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://www.google.com https://meet.jit.si https://checkout.razorpay.com https://challenges.cloudflare.com; script-src-attr 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https://www.google.com https://www.google.co.in https://googleads.g.doubleclick.net https://www.googleadservices.com https://www.ibgram.com https://*.googleusercontent.com https://images.unsplash.com https://randomuser.me https://api.qrserver.com https://www.googletagmanager.com https://www.google-analytics.com; font-src 'self' https://esm.sh; connect-src 'self' http: https: ws: wss:; frame-src 'self' https:; object-src 'none'; base-uri 'self'; form-action 'self' https://*.razorpay.com; frame-ancestors 'none';";

    const baseHeaders = [
      { key: "Content-Security-Policy", value: csp },
      { key: "X-DNS-Prefetch-Control", value: "on" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: 'camera=(self "https://meet.jit.si"), microphone=(self "https://meet.jit.si"), display-capture=(self "https://meet.jit.si"), geolocation=(self)' },
    ];

    // HSTS only makes sense over HTTPS in production.
    if (isProd) {
      baseHeaders.push({
        key: "Strict-Transport-Security",
        value: "max-age=63072000; includeSubDomains; preload",
      });
    }

    const staticAssetHeaders = [
      {
        key: "Cache-Control",
        value: "public, max-age=31536000, immutable",
      },
    ];
    const adminNoStoreHeaders = [
      ...baseHeaders,
      { key: "Cache-Control", value: "no-store, no-cache, must-revalidate, proxy-revalidate" },
      { key: "Pragma", value: "no-cache" },
      { key: "Expires", value: "0" },
    ];

    return [
      { source: "/admin/:path*", headers: adminNoStoreHeaders },
      { source: "/admin/api/:path*", headers: adminNoStoreHeaders },
      { source: "/images/:path*", headers: staticAssetHeaders },
      { source: "/Admission/:path*", headers: staticAssetHeaders },
      // Narrowed from "/uploads/:path*" to the folders that are genuinely
      // public. Resumes, ID scans and degree certificates now live outside
      // public/ and are served only through /admin/api/documents, but this
      // rule used to hand a year-long immutable cache to ANYTHING under
      // /uploads — so a document that slipped back in would be cached by every
      // proxy between here and the reader, and stay readable after the file
      // itself was deleted. Only avatars and blog art belong here.
      { source: "/uploads/blog/:path*", headers: staticAssetHeaders },
      { source: "/uploads/blog-og/:path*", headers: staticAssetHeaders },
      { source: "/uploads/tutor-photos/:path*", headers: staticAssetHeaders },
      { source: "/uploads/student-photos/:path*", headers: staticAssetHeaders },
      { source: "/uploads/tutors/:path*", headers: staticAssetHeaders },
      { source: "/ibgramlogo.png", headers: staticAssetHeaders },
      { source: "/student_sophia_usa_review_avatar.png", headers: staticAssetHeaders },
      { source: "/student_malik_dubai_review_avatar.png", headers: staticAssetHeaders },
      { source: "/student_sarah_london_review_avatar.png", headers: staticAssetHeaders },
      { source: "/tutor_sarah_avatar_1775559612425.png", headers: staticAssetHeaders },
      { source: "/tutor_james_avatar_1775559651647.png", headers: staticAssetHeaders },
      { source: "/tutor_elena_avatar_1775559725738.png", headers: staticAssetHeaders },
      {
        source: "/(.*)",
        headers: baseHeaders,
      },
    ];
  },
};

export default nextConfig;
