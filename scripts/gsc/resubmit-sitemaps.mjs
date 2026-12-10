// Re-submits every sitemap to Search Console after a deploy, which nudges Google
// to re-crawl rather than waiting for its own schedule.
//
// Submitting the index alone is not enough here: each child is registered
// separately, and a child that is not resubmitted keeps its old lastDownloaded.
// Both the index and every child go in, on both properties the site is verified
// under (the domain property and the https://www URL-prefix one).
//
// The child list is read from the live index rather than typed here: the typed
// list had already drifted and was missing the Saudi sitemap.
import path from "node:path";
import { google } from "googleapis";

const SITES = ["sc-domain:ibgram.com", "https://www.ibgram.com/"];
const INDEX = "https://www.ibgram.com/sitemap.xml";

const auth = new google.auth.GoogleAuth({
  keyFile: path.join(process.cwd(), "Iamuseragent.json"),
  scopes: ["https://www.googleapis.com/auth/webmasters"],
});
const wm = google.webmasters({ version: "v3", auth });

const indexXml = await (await fetch(INDEX)).text();
const children = [...indexXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
if (children.length === 0) throw new Error(`${INDEX} lists no child sitemaps - not submitting anything`);

for (const site of SITES) {
  let known = [];
  try {
    known = ((await wm.sitemaps.list({ siteUrl: site })).data.sitemap ?? []).map((s) => s.path);
  } catch (e) {
    console.log(`\n${site}: cannot list sitemaps (${String(e.message ?? e).slice(0, 80)}) - skipped`);
    continue;
  }
  const targets = [...new Set([INDEX, ...children, ...known])];

  console.log(`\nsubmitting ${targets.length} sitemaps to ${site}`);
  let ok = 0, failed = 0;
  for (const feedpath of targets) {
    try {
      await wm.sitemaps.submit({ siteUrl: site, feedpath });
      console.log(`  OK    ${feedpath}`);
      ok++;
    } catch (e) {
      console.log(`  FAIL  ${feedpath}  ${String(e.message ?? e).slice(0, 90)}`);
      failed++;
    }
  }
  console.log(`submitted ${ok}, failed ${failed}`);

  // Read back so the result is Google's own record, not just our request count.
  const after = await wm.sitemaps.list({ siteUrl: site });
  console.log(`=== SEARCH CONSOLE STATE: ${site} ===`);
  for (const s of (after.data.sitemap ?? []).sort((a, b) => (b.contents?.[0]?.submitted ?? 0) - (a.contents?.[0]?.submitted ?? 0))) {
    const n = Number(s.contents?.[0]?.submitted ?? 0);
    console.log(`  ${String(n).padStart(5)} urls  errors ${s.errors ?? 0}  warnings ${s.warnings ?? 0}  lastSubmitted ${String(s.lastSubmitted ?? "-").slice(0, 10)}  ${s.path}`);
  }
}
