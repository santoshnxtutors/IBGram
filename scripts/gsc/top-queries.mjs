// Builds src/lib/seo/gsc-queries.json: the Search Console queries each page really receives.
// src/lib/seo/gsc-keywords.ts merges them into that page's <meta name="keywords">.
//
//   node scripts/gsc/top-queries.mjs                                  page x query, last 90 days, from the API
//   node scripts/gsc/top-queries.mjs --from-file tmp/gscfix/sa.json   rebuild from a saved dump (key pq90)
//
// Output: { "/path/": ["query", ...] }, keys sorted, at most 10 queries a page, most impressions first.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT = path.join(ROOT, "src", "lib", "seo", "gsc-queries.json");
const PER_PAGE = 10;
const MIN_IMPRESSIONS = 2;

// ponytail: the two lists below are blocklists, not a relevance model. They hold what the
// December 2026 pull surfaced; read the output after a new pull and add what it brings.

// Other tutoring companies and sites: a page must not carry a rival's name as its own keyword.
// Regex fragments, matched from a word start.
const COMPETITORS = [
  // the large ones, whether or not they are in the data yet
  "vedantu", "byju", "tutopiya", "revision ?village", "save ?my ?exams", "tribe ?topper", "super ?prof",
  "urban ?pro", "teacheron", "preply", "chegg", "khan ?academy", "cuemath", "unacademy",
  // named in the property's own queries
  "^baccalaureate classes$", "^ib academy$", "ib global academy", "ib professional", "ib super\\b", "ib45",
  "paper tutors real", "ample classes", "time4maths", "tutoraa", "tutridge", "horizontutors", "ibcoders",
  "igcseprep", "chemistryhometutor", "ibigcsehometuition", "owlbama", "honestyreviewed", "elimuhub",
  "edulab", "overmugged", "ibrain", "iguide", "brentwood tutoring", "tutoring club", "nixor", "xylem learning",
  "acer institute", "g20eduhub", "quantum leap", "bookdp", "semesteria", "tutorshub", "verifiedib",
  "atomi\\b", "pmt\\b", "duolingo", "english guru", "green board", "ibrahim tuition", "dynamic center",
  "standard coaching", "delhi academy", "algebra education", "vivek maths", "seoulina", "wysax",
];

// On-topic by its words, but about something the site does not do or somebody else's business.
const JUNK = [
  "gramweekly", "igram", "abacus", "iit\\b", "jee\\b", "neet\\b", "cuet\\b", "series \\d", // other exams and sites
  "intelligence bureau", "ib training cent", "s & ib", // "IB" the bureau and the bank
  "residential school", "complaints", "(?:school|campus|academy|university|college)\\b.*\\breviews",
  "pin code", "phone number", "jobs in the last \\d+ days",
  "^ib ?gr?a?$", // the brand, typed halfway
];

const BLOCKED = new RegExp(`\\b(?:${[...COMPETITORS, ...JUNK].join("|")})`);

// A keyword has to mention what the site does...
const ON_TOPIC =
  /\b(?:ib|ibdp|ibmyp|ibgram|igcse|gcse|myp|pyp|dp|tok|ee|ia|cas|gdc|sat|hl|sl|aa|ai|[ao][ -]?levels?|baccalaureate|cambridge|edexcel|tutor\w*|tuition\w*|tution\w*|teach\w*|coach\w*|class(?:es)?|course\w*|school\w*|exam\w*|essay\w*|criteri\w+|math\w*|jobs?|students?|revision|syllabus|curriculum|approaches|perspectives?)\b/;

const words = (text) => text.split(/[^a-z0-9]+/).filter(Boolean);

/** ...or be made only of the page's own slug words: a tutor's name on their profile, a syllabus code. */
function onTopic(query, pagePathname) {
  if (ON_TOPIC.test(query)) return true;
  const slugWords = new Set(words(pagePathname));
  return words(query).every((word) => slugWords.has(word));
}

/** "/path/" for a www.ibgram.com page URL, else null. Lower-cased with a trailing slash, as normalizePath does. */
function pagePath(pageUrl) {
  if (/[?#]/.test(pageUrl)) return null;
  let url;
  try {
    url = new URL(pageUrl);
  } catch {
    return null;
  }
  if (url.hostname !== "www.ibgram.com") return null;
  const pathname = url.pathname.replace(/\/{2,}/g, "/").toLowerCase();
  if (/\.[a-z0-9]+$/.test(pathname) || /^\/(api|_next)\//.test(pathname)) return null; // a file, not a page
  return pathname.endsWith("/") ? pathname : `${pathname}/`;
}

/** The query as a keyword, or the name of the rule that rejects it. */
function cleanQuery(raw, pagePathname) {
  const query = raw.toLowerCase().replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
  if (query.length > 60 || query.split(" ").length > 8) return { drop: "too long" };
  // Anything but letters, digits, space and & ' + - . / is another language or a search operator.
  if (/[^a-z0-9 &'+\-./]/.test(query) || /(?:^| )-/.test(query)) return { drop: "characters" };
  if (/https?|www\.|[a-z0-9-]\.[a-z]{2,}\b/.test(query)) return { drop: "url" };
  if (BLOCKED.test(query)) return { drop: "competitor or junk" };
  if (!onTopic(query, pagePathname)) return { drop: "off topic" };
  return { query };
}

/** Rows as [pageUrl, query, clicks, impressions]. */
async function loadRows() {
  const fileFlag = process.argv.indexOf("--from-file");
  if (fileFlag >= 0) {
    const dump = JSON.parse(fs.readFileSync(path.resolve(process.argv[fileFlag + 1]), "utf8"));
    return dump.pq90.map((row) => [row.k[0], row.k[1], row.c, row.i]);
  }
  const { google } = await import("googleapis");
  const auth = new google.auth.GoogleAuth({
    keyFile: path.join(ROOT, "Iamuseragent.json"),
    scopes: ["https://www.googleapis.com/auth/webmasters.readonly"],
  });
  const searchConsole = google.webmasters({ version: "v3", auth });
  const day = (ago) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
  const rows = [];
  for (let startRow = 0; ; startRow += 25000) {
    const { data } = await searchConsole.searchanalytics.query({
      siteUrl: "sc-domain:ibgram.com",
      requestBody: {
        startDate: day(92),
        endDate: day(2),
        dimensions: ["page", "query"],
        rowLimit: 25000,
        startRow,
        dataState: "all",
      },
    });
    const batch = data.rows ?? [];
    rows.push(...batch.map((row) => [row.keys[0], row.keys[1], row.clicks, row.impressions]));
    if (batch.length < 25000) break;
  }
  return rows;
}

const rows = await loadRows();
const dropped = {};
const byPage = new Map(); // path -> Map(query -> { clicks, impressions })
for (const [pageUrl, rawQuery, clicks, impressions] of rows) {
  const pagePathname = pagePath(pageUrl);
  const { query, drop } = pagePathname ? cleanQuery(rawQuery, pagePathname) : { drop: "not a page" };
  if (drop) {
    dropped[drop] = (dropped[drop] ?? 0) + 1;
    continue;
  }
  const queries = byPage.get(pagePathname) ?? byPage.set(pagePathname, new Map()).get(pagePathname);
  const seen = queries.get(query) ?? { clicks: 0, impressions: 0 };
  queries.set(query, { clicks: seen.clicks + clicks, impressions: seen.impressions + impressions });
}

const out = {};
for (const pagePathname of [...byPage.keys()].sort()) {
  const top = [...byPage.get(pagePathname)]
    .filter(([, stats]) => stats.impressions >= MIN_IMPRESSIONS)
    .sort(([a, x], [b, y]) => y.impressions - x.impressions || y.clicks - x.clicks || a.localeCompare(b))
    .slice(0, PER_PAGE)
    .map(([query]) => query);
  if (top.length > 0) out[pagePathname] = top;
}

fs.writeFileSync(OUT, `${JSON.stringify(out, null, 1)}\n`);
const total = Object.values(out).reduce((sum, queries) => sum + queries.length, 0);
console.log(`${rows.length} rows -> ${Object.keys(out).length} pages, ${total} queries, ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`);
console.log("dropped rows:", JSON.stringify(dropped));
console.log(`wrote ${path.relative(ROOT, OUT)}`);
