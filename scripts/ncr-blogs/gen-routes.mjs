// Pulls every live URL from the production sitemap index into routes.txt (same
// role as scripts/uae-blogs/routes.txt): the gate's whitelist for internal links.
import fs from "node:fs";
const SITE = "https://www.ibgram.com";
const text = async (u) => (await fetch(u, { headers: { "user-agent": "Mozilla/5.0 (compatible; IBGramAudit/1.0)" } })).text();
const locs = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

const index = await text(`${SITE}/sitemap.xml`);
const children = locs(index).filter((u) => u.endsWith(".xml"));
const all = new Set();
for (const u of index.includes("<sitemapindex") ? children : [`${SITE}/sitemap.xml`]) {
  try {
    const xml = await text(u);
    for (const loc of locs(xml)) all.add(new URL(loc).pathname);
  } catch (e) {
    console.error(`failed ${u}: ${e.message}`);
  }
}
const sorted = [...all].sort();
fs.writeFileSync(new URL("./routes.txt", import.meta.url), sorted.join("\n") + "\n");
console.log(`wrote ${sorted.length} routes`);
