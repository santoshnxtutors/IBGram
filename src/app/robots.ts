import type { MetadataRoute } from "next";
import { getActiveRobotsRules } from "@/lib/seo/seo-db";
import { SITE_URL } from "@/lib/seo/slug-utils";

type RobotsRule = {
  userAgent: string | string[];
  allow?: string | string[];
  disallow?: string | string[];
  crawlDelay?: number;
};

const PRIVATE_DISALLOWS = [
  "/admin/",
  "/admin/api/",
  "/api/",
  "/login/",
  "/signup/",
  "/student/",
  "/review/",
  "/preview/",
  "/draft/",
  "/cart/",
  "/checkout/",
  "/search",
  "/tutor-compare/",
  "/jobs/*/apply/",
  "/*?q=",
  "/*?search=",
  "/*?sort=",
  "/*?filter=",
  "/*?ref=",
  "/*?utm_",
  "/*&utm_",
];

// Per the robots.txt spec a crawler obeys ONLY the most specific user-agent
// group that matches its name and ignores the wildcard `*` group entirely.
// So every named bot must repeat the private disallows, otherwise admin/API/
// auth/search URLs become crawlable for that bot even though `*` blocks them.
const NAMED_BOTS = [
  "Googlebot",
  "Googlebot-Image",
  "bingbot",
  "ChatGPT-User",
  "OAI-SearchBot",
  "Claude-SearchBot",
  "Claude-User",
  "PerplexityBot",
  "Applebot",
];

// Scrapers, SEO tools and AI-training crawlers: shut out of everything. The
// polite ones obey this; src/proxy.ts answers the rest with a 403 regardless.
// Google-Extended and Applebot-Extended are training opt-out tokens only; they
// do not touch Google Search, AI Overviews or Apple search.
export const BLOCKED_BOTS = [
  "GPTBot",
  "ClaudeBot",
  "Claude-Web",
  "anthropic-ai",
  "Google-Extended",
  "Applebot-Extended",
  "CCBot",
  "Bytespider",
  "cohere-ai",
  "Meta-ExternalAgent",
  "FacebookBot",
  "Amazonbot",
  "Diffbot",
  "ImagesiftBot",
  "Omgilibot",
  "Timpibot",
  "AhrefsBot",
  "SemrushBot",
  "MJ12bot",
  "DotBot",
  "BLEXBot",
  "DataForSeoBot",
  "serpstatbot",
  "PetalBot",
  "MegaIndex",
  "Barkrowler",
  "SeekportBot",
  "ia_archiver",
  "archive.org_bot",
];
const BLOCK_RULE: RobotsRule = { userAgent: BLOCKED_BOTS, disallow: "/" };

// `/api/media/` serves public blog/tutor images. Longest match wins, so this
// beats `Disallow: /api/` and lets Google fetch and index those images.
// `/_next/static/` is the CSS/JS a crawler needs to render the page at all. A
// DB rule adds `Disallow: /_next/` to the `*` group; the longer Allow path wins
// over it, so renderers never get a blocked stylesheet or bundle.
const PUBLIC_ALLOWS = ["/", "/api/media/", "/_next/static/"];

const BASE_RULES: RobotsRule[] = [
  { userAgent: "*", allow: PUBLIC_ALLOWS, disallow: PRIVATE_DISALLOWS },
  ...NAMED_BOTS.map((userAgent) => ({ userAgent, allow: PUBLIC_ALLOWS, disallow: PRIVATE_DISALLOWS })),
  BLOCK_RULE,
];

const SITEMAP_URL = `${SITE_URL}/sitemap.xml`;

export default async function robots(): Promise<MetadataRoute.Robots> {
  const dbRows = await getActiveRobotsRules().catch(() => []);
  if (dbRows.length === 0) return { rules: BASE_RULES, sitemap: SITEMAP_URL };

  const grouped = new Map<string, { allow: string[]; disallow: string[]; crawlDelay?: number }>();
  for (const row of dbRows) {
    const ua = row.userAgent || "*";
    // A DB row cannot reopen the site to a blocked bot.
    if (BLOCKED_BOTS.includes(ua)) continue;
    const bucket = grouped.get(ua) ?? { allow: [], disallow: [] };
    const directive = row.directive.toLowerCase();

    if (directive === "allow") bucket.allow.push(row.path);
    else if (directive === "disallow") bucket.disallow.push(row.path);
    else if (directive === "crawl-delay") {
      const delay = Number(row.path);
      if (Number.isFinite(delay)) bucket.crawlDelay = delay;
    }

    grouped.set(ua, bucket);
  }

  const dbRules: RobotsRule[] = [];
  for (const [userAgent, bucket] of grouped.entries()) {
    // PUBLIC_ALLOWS and PRIVATE_DISALLOWS are the floor for every group, not a
    // fallback. A DB row saying `Allow: /` used to REPLACE the allow list, which
    // dropped `/_next/static/` while a DB `Disallow: /_next/` stayed — so the
    // `*` group told every renderer outside NAMED_BOTS that the CSS and JS were
    // off limits. Union instead, and give named bots the private disallows too,
    // since a crawler obeys only its own group and ignores `*` entirely.
    dbRules.push({
      userAgent,
      allow: [...new Set([...PUBLIC_ALLOWS, ...bucket.allow])],
      disallow: [...new Set([...PRIVATE_DISALLOWS, ...bucket.disallow])],
      ...(bucket.crawlDelay ? { crawlDelay: bucket.crawlDelay } : {}),
    });
  }

  const dbUserAgents = new Set(dbRules.map((rule) => rule.userAgent));
  const preservedRules = BASE_RULES.filter((rule) => typeof rule.userAgent !== "string" || !dbUserAgents.has(rule.userAgent));

  return { rules: [...dbRules, ...preservedRules], sitemap: SITEMAP_URL };
}
