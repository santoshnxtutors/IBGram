/**
 * Builds the SEO health artefact that /admin/seo/health reads.
 *
 *   node scripts/seo/build-seo-graph.mjs                              crawl production
 *   node scripts/seo/build-seo-graph.mjs --limit 50                   smoke run
 *   node scripts/seo/build-seo-graph.mjs --base http://localhost:3000
 *   node scripts/seo/build-seo-graph.mjs --expected http://localhost:3000
 *   node scripts/seo/build-seo-graph.mjs --out var/seo-graph.json
 *
 * ## Why a crawl and not the JSON page stores
 *
 * The obvious source is the JSON page stores under `src/lib`, and it is the
 * wrong one. (Writing that glob out in full here would close this comment:
 * the set wildcard is followed by a slash. That is how this file first
 * shipped, and `node` would not parse it.)
 * Those stores hold prose; the internal links for the /uae/, /saudi-arabia/
 * and /mumbai/ sets are generated in TypeScript at render time and are not in
 * the JSON at all. `scripts/gsc/link-graph.cjs` reads the stores and reports
 * 1,960 pages; this script's first run against production found 9,496 URLs in
 * the sitemap index. The gap is partly the generated links above and partly
 * that it assumes every shard is an array when the /uae/, /mumbai/ and
 * /saudi-arabia/ shards are slug-keyed objects, so it reads zero pages from
 * them. A link graph that silently omits four fifths of the site reports four
 * fifths of the site as having no outbound links, which is worse than no graph.
 *
 * The rendered page is the only place where "what this page actually links to"
 * is true, so that is what gets read. One pass over the sitemap collects the
 * link graph, the titles, the descriptions, the H1s, the canonicals AND which
 * URLs answer 200 — every input the health board needs, from one source, with
 * no coupling to any store's shape.
 *
 * ## What it costs
 *
 * One HTTP request per sitemap URL. That is why it is a nightly job and not a
 * page load, and why the board refuses to present its numbers without saying
 * when they were gathered.
 */
import fs from "node:fs";
import path from "node:path";

import { requiredPropertyIssues } from "../../src/lib/seo/schema-required.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fallback;
};

const BASE = String(flag("base", "https://www.ibgram.com")).replace(/\/+$/, "");
const EXPECTED_BASE = flag("expected", null);
const OUT = path.resolve(process.cwd(), String(flag("out", "var/seo-graph.json")));
const CONCURRENCY = Math.max(1, Number(flag("concurrency", "8")) || 8);
const LIMIT = Number(flag("limit", "0")) || 0;
const PROBE_LIMIT = Number(flag("probe-limit", "500")) || 500;
const TIMEOUT = Number(flag("timeout", "30000")) || 30000;

const log = (...parts) => console.log(...parts);

async function get(url, method = "GET") {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  try {
    const res = await fetch(url, { method, signal: controller.signal, redirect: "manual" });
    const body = method === "GET" && res.status === 200 ? await res.text() : "";
    return { status: res.status, body, location: res.headers.get("location") };
  } catch {
    return { status: 0, body: "", location: null };
  } finally {
    clearTimeout(timer);
  }
}

const locsOf = (xml) => [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => m[1]);

/** Every URL in a sitemap index and its children. */
async function sitemapUrls(base) {
  const index = await get(`${base}/sitemap.xml`);
  if (index.status !== 200) {
    log(`  ${base}/sitemap.xml -> HTTP ${index.status}`);
    return [];
  }
  const entries = locsOf(index.body);
  const children = entries.filter((u) => /sitemap[^/]*\.xml$/i.test(u));
  if (children.length === 0) return entries;

  const urls = new Set();
  for (const child of children) {
    // The index carries absolute production URLs, so against a non-production
    // base the child must be rewritten or the crawl silently grades production.
    const rewritten = child.replace(/^https?:\/\/[^/]+/, base);
    const res = await get(rewritten);
    if (res.status !== 200) {
      log(`  ${rewritten} -> HTTP ${res.status}`);
      continue;
    }
    for (const loc of locsOf(res.body)) urls.add(loc.replace(/^https?:\/\/[^/]+/, base));
  }
  return [...urls];
}

const pick = (html, re) => {
  const m = re.exec(html);
  return m ? m[1].replace(/\s+/g, " ").trim() : null;
};

/**
 * Every `@type` in the page's JSON-LD, how many blocks failed to parse, and
 * which required properties are missing (rules in src/lib/seo/schema-required.mjs).
 *
 * A block that does not parse is invisible to Google however correct the
 * template thought it was, so it is counted rather than skipped.
 */
function parseSchema(html) {
  const types = new Set();
  const issues = new Set();
  let invalid = 0;
  const blocks = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const block of blocks) {
    let parsed;
    try {
      parsed = JSON.parse(block[1]);
    } catch {
      invalid += 1;
      continue;
    }
    const walk = (node) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== "object") return;
      const t = node["@type"];
      if (typeof t === "string") types.add(t);
      else if (Array.isArray(t)) for (const one of t) if (typeof one === "string") types.add(one);
      if (Array.isArray(node["@graph"])) node["@graph"].forEach(walk);
    };
    walk(parsed);
    for (const issue of requiredPropertyIssues(parsed)) issues.add(issue);
  }
  return { types: [...types], invalid, issues: [...issues] };
}

function parsePage(html) {
  const hrefs = [...html.matchAll(/<a\b[^>]*?\shref=["']([^"'>]+)["']/gi)].map((m) => m[1]);
  return {
    schema: parseSchema(html),
    title: pick(html, /<title[^>]*>([\s\S]*?)<\/title>/i),
    description: pick(html, /<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i),
    h1: pick(html, /<h1[^>]*>([\s\S]*?)<\/h1>/i)?.replace(/<[^>]+>/g, "").trim() || null,
    canonical: pick(html, /<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']*)["']/i),
    hrefs,
  };
}

/** Run `worker` over `items` with a fixed pool. No dependency, no cleverness. */
async function pool(items, size, worker) {
  let next = 0;
  const run = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      await worker(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, run));
}

const pathOf = (url) => {
  try {
    return new URL(url, BASE).pathname;
  } catch {
    return null;
  }
};

(async () => {
  log(`crawling ${BASE}`);
  let urls = await sitemapUrls(BASE);
  if (urls.length === 0) {
    console.error(`No sitemap URLs found at ${BASE}. Nothing to build.`);
    process.exit(1);
  }
  log(`  sitemap: ${urls.length} URLs`);
  if (LIMIT > 0) {
    urls = urls.slice(0, LIMIT);
    log(`  --limit ${LIMIT}: crawling the first ${urls.length}`);
  }

  const sitemap = urls.map(pathOf).filter(Boolean);
  const pages = [];
  const live = new Set();
  const seenTargets = new Set();
  let done = 0;
  let dead = 0;

  await pool(urls, CONCURRENCY, async (url) => {
    const res = await get(url);
    done += 1;
    if (done % 200 === 0) log(`  ${done}/${urls.length}`);
    const self = pathOf(url);
    if (!self) return;
    if (res.status !== 200) {
      dead += 1;
      return;
    }
    live.add(self);
    const parsed = parsePage(res.body);
    const links = [];
    for (const href of parsed.hrefs) {
      if (/^(mailto:|tel:|javascript:|#)/i.test(href)) continue;
      const target = pathOf(href);
      if (!target) continue;
      links.push(target);
      seenTargets.add(target);
    }
    pages.push({
      path: self,
      title: parsed.title,
      description: parsed.description,
      h1: parsed.h1,
      canonical: parsed.canonical,
      links,
      schema: parsed.schema,
    });
  });

  log(`  crawled ${pages.length} pages, ${dead} did not answer 200`);

  /**
   * Direction two of the deploy gap: a page the site still serves that no
   * sitemap lists. Without this probe `live` is a subset of `sitemap`, the
   * "stale" column can never be non-zero, and a section that structurally
   * cannot fire is a section that lies.
   */
  const sitemapSet = new Set(sitemap);
  const unlisted = [...seenTargets].filter((p) => !sitemapSet.has(p) && !live.has(p)).slice(0, PROBE_LIMIT);
  if (unlisted.length) {
    log(`  probing ${unlisted.length} linked-but-unlisted paths`);
    await pool(unlisted, CONCURRENCY, async (p) => {
      const res = await get(`${BASE}${p}`, "HEAD");
      if (res.status === 200) live.add(p);
    });
  }

  let expected = sitemap;
  let source = `crawl of ${BASE} (${pages.length} pages), compared against its own sitemap`;
  if (EXPECTED_BASE) {
    const base = String(EXPECTED_BASE).replace(/\/+$/, "");
    log(`fetching the expected sitemap from ${base}`);
    const expectedUrls = await sitemapUrls(base);
    if (expectedUrls.length) {
      expected = expectedUrls
        .map((u) => {
          try {
            return new URL(u, base).pathname;
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      source = `crawl of ${BASE} (${pages.length} pages), compared against the sitemap published by ${base}`;
      log(`  expected: ${expected.length} URLs`);
    } else {
      log(`  ${base} served no sitemap; falling back to ${BASE}'s own`);
    }
  }

  /**
   * A --limit run produces a PARTIAL artefact, and the board reads `source`
   * verbatim. Without this line a four-page smoke run would render as the
   * whole site's health, which is the one failure mode a freshness banner
   * cannot catch — the artefact is current and still wrong.
   */
  if (LIMIT > 0) source += ` — PARTIAL: --limit ${LIMIT} was used, so only the first ${LIMIT} sitemap URLs were crawled`;

  const artefact = {
    version: 1,
    builtAt: new Date().toISOString(),
    source,
    stores: [
      { name: "sitemap URLs", pages: sitemap.length },
      { name: "answered 200", pages: live.size },
      { name: "linked-but-unlisted probed", pages: unlisted.length },
    ],
    sitemap: expected,
    live: [...live],
    pages,
    edges: pages.reduce((n, p) => n + p.links.length, 0),
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(artefact), "utf8");
  const mb = (fs.statSync(OUT).size / 1_048_576).toFixed(1);
  log(`\nwrote ${OUT} (${mb} MB)`);
  log(`  ${artefact.pages.length} pages, ${artefact.edges} internal links, ${artefact.live.length} live, ${artefact.sitemap.length} expected`);
})();
