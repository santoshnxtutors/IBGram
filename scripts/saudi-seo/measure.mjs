// Reproduces the gate's own word count, block by block, without running the gate.
//
//   node scripts/saudi-seo/measure.cjs tmp/saudi-seo/agent-out/<slug>.json
//
// Writers' own estimates run 5-18% light against build.ts, so "write to ~5,000" reliably lands
// over the 5,200 cap and costs a gate round-trip per page. Measuring first turns that into one
// pass. Written by a writer agent mid-wave and kept because it was the single biggest
// round-trip saver anyone produced.
import { readFileSync } from "node:fs";
const c = JSON.parse(readFileSync(process.argv[2], "utf8"));
const w = (t) => String(t || "").split(/\s+/).filter(Boolean).length;
const sum = (a) => a.reduce((x, y) => x + y, 0);
const rows = [];
rows.push(["hero", w(c.heroSubtitle) + w(c.tutorsIntro) + sum(c.heroTrustPoints.map(w)) + sum(c.heroStats.map(s => w(s.value) + w(s.label)))]);
rows.push(["intro", w(c.intro.heading) + sum(c.intro.paragraphs.map(w)) + sum((c.intro.bullets || []).map(w))]);
rows.push(["  intro.paras", sum(c.intro.paragraphs.map(w))]);
rows.push(["programmes", w(c.programmesIntro) + sum(c.programmes.map(p => w(p.name) + w(p.ageRange) + w(p.description) + w(p.countryNote)))]);
rows.push(["subjects", w(c.subjectsIntro) + sum(c.subjects.map(s => w(s.name) + w(s.levels) + w(s.description)))]);
rows.push(["igcseSubjects", w(c.igcseSubjectsIntro) + sum((c.igcseSubjects || []).map(s => w(s.name) + w(s.levels) + w(s.description)))]);
rows.push(["regions", w(c.regionsIntro) + sum(c.regions.map(r => w(r.name) + w(r.note)))]);
rows.push(["clusters", sum(c.schoolClusters.map(s => w(s.city) + w(s.note) + sum(s.schools.map(w)))) + w(c.schoolDisclaimer)]);
rows.push(["modes", w(c.modesIntro) + sum(c.modes.map(m => w(m.title) + w(m.description) + sum(m.bullets.map(w))))]);
c.sections.forEach((s, i) => {
  const p = sum(s.paragraphs.map(w));
  const b = sum((s.bullets || []).map(w));
  const t = s.table ? w(s.table.caption) + sum(s.table.columns.map(w)) + sum(s.table.rows.flat().map(w)) : 0;
  rows.push([`sec${i} paras=${p} bullets=${b} table=${t}`, w(s.heading) + p + b + t]);
});
rows.push(["process", sum(c.process.map(p => w(p.title) + w(p.description)))]);
rows.push(["whyPoints", sum(c.whyPoints.map(p => w(p.title) + w(p.description)))]);
c.faqs.forEach((f, i) => rows.push([`faq${i} a=${w(f.answer)}`, w(f.question) + w(f.answer)]));
rows.push(["closing", w(c.closingHeading) + w(c.closingBody)]);
let total = 0;
for (const [k, v] of rows) { if (!k.startsWith("  ")) total += v; console.log(String(v).padStart(5), k); }
console.log("TOTAL(approx)", total);
