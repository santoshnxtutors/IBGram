// Builds src/lib/seo/search-targets.json from a Search Console pull:
//   - owner links: every page Google rotates through a query family links to the one page that
//     should rank for it, with the exact phrase as anchor (the UAE fix, generalised)
//   - title / description / H1 rewritten for the queries each page already gets impressions for
//
//   node scripts/gsc/build-search-targets.mjs [dir]       dir defaults to tmp/gsc-dec18
//
// Inputs in dir: owners.json (family -> owner + cannibals), sitemap.tsv (live sitemap URLs),
// out/batch-*.json (writer output, checked by check.mjs). Removes nothing: only adds links and
// replaces snippets; every sitemap URL keeps its own canonical.
import fs from "node:fs";
import path from "node:path";

const DIR = process.argv[2] ?? "tmp/gsc-dec18";
const OUT = "src/lib/seo/search-targets.json";
const MAX_LINKS = 3;
const MAX_HUB_LINKS = 10;

const owners = JSON.parse(fs.readFileSync(path.join(DIR, "owners.json"), "utf8"));
const rows = fs.readFileSync(path.join(DIR, "sitemap.tsv"), "utf8").trim().split("\n").map((l) => l.split("\t").map((x) => x.trim()));
const sitemap = new Set(rows.map(([, p]) => p));
sitemap.add("/");
const indianCity = new Set(rows.filter(([section]) => section === "indian-cities").map(([, p]) => p));

// A place-specific owner only takes votes from pages about the same place: /singapore/ showed up
// for "ib myp maths home tutor", but a Singapore family has no use for a Gurgaon home tutor.
const placeOf = (p) => (/gurgaon|gurugram/.test(p) ? "gurgaon" : /mumbai/.test(p) ? "mumbai" : /\/uae\/|dubai|abu.dhabi|sharjah|ajman|fujairah/.test(p) ? "uae" : p.startsWith("/india/") || indianCity.has(p) ? "india" : null);
const samePlace = (page, owner) => {
  const o = placeOf(owner);
  if (!o) return true;
  const p = placeOf(page);
  return p === o || (o === "india" && p !== null);
};

// Pages that already carry their own owner links, or where a search-owner chip makes no sense.
// ponytail: UAE removed from skip — getUaeOwnerLinks is deduped via seeAlsoLinks(), so both systems coexist
const SKIP_PAGE = (p) => p === "/" || p.startsWith("/tutor-profile/") || p.startsWith("/resources/");

// Location rules: every page about a place points at that place's main IB / IGCSE page, so the
// family vote reaches pages Search Console has no rows for yet.
const LOCATIONS = [
  { test: /gurgaon|gurugram/, ib: ["/gurgaon/ib-home-tutor-gurgaon/", "IB Tutor in Gurgaon"], igcse: ["/gurgaon/igcse-home-tutor/", "IGCSE Tutor in Gurgaon"] },
  { test: /^\/mumbai\/|-mumbai\b/, ib: ["/mumbai/ib-home-tutor-near-me/", "IB Tutor in Mumbai"], igcse: ["/mumbai/best-igcse-coaching/", "IGCSE Tutor in Mumbai"] },
  { test: /dubai|\/uae\//, ib: ["/uae/dubai/best-ib-tutor/", "Best IB Tutor in Dubai"], igcse: ["/uae/dubai/best-igcse-online-tutor/", "Best IGCSE Tutor in Dubai"] },
];

const candidates = new Map(); // page -> [{href, label, spec, impr}]
const add = (page, href, label, spec, impr) => {
  if (page === href || SKIP_PAGE(page) || !sitemap.has(page)) return;
  if (!sitemap.has(href)) throw new Error(`owner not in sitemap: ${href}`);
  if (!samePlace(page, href)) return;
  (candidates.get(page) ?? candidates.set(page, []).get(page)).push({ href, label, spec, impr });
};

for (const f of owners) {
  const spec = f.family.split(" ").length;
  for (const page of f.cannibals) {
    if (page.startsWith("/jobs/") !== f.owner.startsWith("/jobs/")) continue; // job seekers and parents are different searches
    add(page, f.owner, f.label, spec, f.impr);
  }
}
for (const page of sitemap) {
  for (const loc of LOCATIONS) {
    if (!loc.test.test(page) || page.startsWith("/jobs/")) continue;
    const igcse = /igcse|cambridge|edexcel|checkpoint/.test(page);
    const ib = /(^|[/-])ib([/-]|$)|myp|pyp|ibdp|-dp-/.test(page);
    if (ib || !igcse) add(page, ...loc.ib, 2, 1e6);
    if (igcse) add(page, ...loc.igcse, 2, 1e6 - 1);
  }
}

// Guides earn most of the site's clicks but linked to no service page: each one now points at
// the tutor page for its subject. First matching rule per guide; spec 2.5 puts it after a
// place-specific family (3 words) and ahead of generic two-word ones.
const BLOG_TOPICS = [
  [/myp.*(math|criteri)|(math|criteri).*myp/, "/programmes/myp/maths-tutor/", "MYP Maths Tutor"],
  [/myp.*english|english.*myp/, "/programmes/myp/english-tutor/", "MYP English Tutor"],
  [/myp/, "/programmes/myp/", "MYP Tutor"],
  [/pyp/, "/programmes/pyp/", "PYP Tutor"],
  [/igcse.*math|math.*igcse|0580|0606/, "/courses/igcse/mathematics/", "IGCSE Maths Tutor"],
  [/igcse.*english|english.*igcse/, "/courses/igcse/english/", "IGCSE English Tutor"],
  [/igcse/, "/igcse/", "IGCSE Tutors"],
  [/gdc|math-a[ai]|maths?-a[ai]|aa-vs-ai|ib-maths?\b|ib-math-/, "/courses/ib/mathematics/", "IB Maths Tutor"],
  [/chemistry/, "/courses/ib/chemistry/", "IB Chemistry Tutor"],
  [/physics/, "/courses/ib/physics/", "IB Physics Tutor"],
  [/biology/, "/courses/ib/biology/", "IB Biology Tutor"],
  [/economics/, "/courses/ib/economics/", "IB Economics Tutor"],
  [/english/, "/courses/ib/english/", "IB English Tutor"],
  [/ib-dp|diploma|tok|extended-essay|-ee-|cas\b|internal-assessment|-ia-|command-terms|ib-exam/, "/programmes/dp/", "IB Diploma Tutor"],
];
for (const page of sitemap) {
  if (!page.startsWith("/blog/") || page.startsWith("/blog/uae/")) continue;
  const hit = BLOG_TOPICS.find(([re]) => re.test(page));
  if (hit) add(page, hit[1], hit[2], 2.5, 1e6);
}

const targets = {};
for (const [page, list] of candidates) {
  const seen = new Set([page]);
  const links = list
    .sort((a, b) => b.spec - a.spec || b.impr - a.impr)
    .filter((l) => !seen.has(l.href) && seen.add(l.href))
    .slice(0, MAX_LINKS)
    .map((l) => [l.href, l.label]);
  if (links.length) targets[page] = { l: links };
}

// Hubs list every owner of their place, so the strongest page of each family is one click from
// the hub every nav link and breadcrumb points at.
const HUBS = {
  "/gurgaon/": (f) => /\bgurgaon\b/.test(f.family),
  "/mumbai/": (f) => /\bmumbai\b/.test(f.family),
  "/india/": (f) => f.owner.startsWith("/india/"),
  "/programmes/myp/": (f) => f.owner.startsWith("/programmes/myp/"),
  "/igcse/": (f) => /\bigcse\b/.test(f.family) && !/gurgaon|mumbai|dubai|india/.test(f.family) && f.owner !== "/igcse/",
};
for (const [hub, pick] of Object.entries(HUBS)) {
  const links = owners.filter((f) => pick(f) && f.owner !== hub && samePlace(hub, f.owner) && !/jobs/.test(f.owner)).map((f) => [f.owner, f.label]);
  const unique = links.filter(([href], i) => links.findIndex(([h]) => h === href) === i).slice(0, MAX_HUB_LINKS);
  if (unique.length) targets[hub] = { ...targets[hub], l: unique };
}

// Snippets
let snippets = 0;
for (const f of fs.readdirSync(path.join(DIR, "out")).filter((f) => /^batch-\d+\.json$/.test(f))) {
  for (const o of JSON.parse(fs.readFileSync(path.join(DIR, "out", f), "utf8"))) {
    if (o.skip) continue;
    if (!sitemap.has(o.url)) throw new Error(`snippet for a URL not in the sitemap: ${o.url}`);
    targets[o.url] = { ...targets[o.url], t: o.title, d: o.description, h: o.h1 };
    snippets++;
  }
}

const sorted = Object.fromEntries(Object.keys(targets).sort().map((k) => [k, Object.fromEntries(["t", "d", "h", "l"].filter((x) => targets[k][x]).map((x) => [x, targets[k][x]]))]));
fs.writeFileSync(OUT, JSON.stringify(sorted, null, 1).replace(/\r\n/g, "\n") + "\n", "utf8");

const withLinks = Object.values(sorted).filter((t) => t.l);
const inbound = new Map();
for (const t of withLinks) for (const [href] of t.l) inbound.set(href, (inbound.get(href) ?? 0) + 1);
console.log(`pages: ${Object.keys(sorted).length}  with links: ${withLinks.length}  with snippets: ${snippets}`);
console.log("most-linked owners:");
for (const [href, n] of [...inbound].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`  ${String(n).padStart(5)}  ${href}`);
