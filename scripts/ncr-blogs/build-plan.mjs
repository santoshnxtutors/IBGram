// Generates plan.json: 50 Gurgaon + 50 Delhi-NCR blog post specs, clustered like the UAE plan
// (cluster = pillar + its spokes link each other; lane = this post's distinct angle so two
// posts on the same cluster don't retread the same ground).
import fs from "node:fs";

const plan = [];
let pillarOf = {};

function cluster(country, name, pillarKw, pillarLane, spokes) {
  const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  const pillarSlug = slugify(`${pillarKw}-guide-${country}`);
  plan.push({ country, slug: pillarSlug, kw: pillarKw, cluster: name, lane: pillarLane, pillar: true });
  for (const [kw, lane] of spokes) {
    const slug = slugify(`${kw}-${country === "gurgaon" ? "gurgaon" : "delhi-ncr"}`);
    plan.push({ country, slug, kw, cluster: name, lane });
  }
}

// ============================== GURGAON (50) ==============================
cluster("gurgaon", "gurgaon-math-aa", "IB Math AA HL tutor New Gurgaon", "pillar: where AA HL tutors cluster across New Gurgaon and why", [
  ["IB Math AA SL tutor Sohna Road", "SL-specific pacing on Sohna Road"],
  ["IB Math AA HL tutor Golf Course Extension Road", "GCER family commute + tutor fit"],
  ["IB Math AA past paper practice Gurgaon", "past-paper drilling method"],
  ["IB Math internal assessment help Gurgaon", "IA topic selection and marking criteria"],
]);
cluster("gurgaon", "gurgaon-math-ai", "IB Math AI HL tutor Sector 56", "pillar: AI HL demand in Sector 56-57 belt", [
  ["IB Math AI SL tutor Gurgaon", "SL vs HL decision for AI students"],
  ["switching from Math AA to AI Gurgaon", "mid-year syllabus switch logistics"],
]);
cluster("gurgaon", "gurgaon-physics", "IB Physics HL tutor DLF Phase 5", "pillar: Physics HL tutoring in DLF Phase 1-5", [
  ["IB Physics SL tutor Gurgaon", "SL syllabus coverage and timing"],
  ["IB Physics IA practical help Gurgaon", "lab write-up and uncertainty analysis"],
  ["IB Physics HL vs SL Gurgaon parents guide", "choosing the right level before Grade 11"],
]);
cluster("gurgaon", "gurgaon-chemistry", "IB Chemistry tutor Sushant Lok", "pillar: Chemistry tutoring across Sushant Lok 1-3", [
  ["IB Chemistry HL tutor Gurgaon", "HL organic and analytical chemistry depth"],
  ["IB Chemistry IA ideas Gurgaon tutor", "safe, markable IA experiment ideas"],
]);
cluster("gurgaon", "gurgaon-biology", "IB Biology HL tutor Palam Vihar", "pillar: Biology HL coaching in Palam Vihar and nearby", [
  ["IB Biology SL tutor Gurgaon", "SL biology syllabus and assessment weighting"],
  ["IB Biology IA data collection Gurgaon", "fieldwork and data logging for the IA"],
]);
cluster("gurgaon", "gurgaon-economics", "IB Economics HL tutor Golf Course Road", "pillar: Economics tutoring on Golf Course Road corridor", [
  ["IB Economics IA commentary help Gurgaon", "three-commentary portfolio strategy"],
  ["IGCSE Economics tutor Gurgaon", "IGCSE economics exam technique"],
]);
cluster("gurgaon", "gurgaon-myp", "IB MYP tutor Udyog Vihar", "pillar: MYP coaching across Udyog Vihar school catchments", [
  ["IB MYP eAssessment preparation Gurgaon", "MYP year 5 on-screen exam prep"],
  ["IB MYP personal project help Gurgaon", "personal project supervision and ATL skills"],
  ["MYP to DP transition tutor Gurgaon", "bridging MYP habits into DP rigour"],
]);
cluster("gurgaon", "gurgaon-pyp", "IB PYP tutor New Gurgaon", "pillar: PYP home support in New Gurgaon", [
  ["IB PYP exhibition help Gurgaon", "PEx project coaching for Grade 5"],
]);
cluster("gurgaon", "gurgaon-dp", "IB DP tutor Golf Course Extension Road", "pillar: full DP coaching along GCER", [
  ["IB DP subject combination advice Gurgaon", "choosing HL/SL combinations early"],
]);
cluster("gurgaon", "gurgaon-tok-ee", "IB TOK and Extended Essay tutor Gurgaon", "pillar: TOK essay and EE supervision", [
  ["IB Extended Essay topic selection Gurgaon", "picking a researchable, markable EE topic"],
  ["IB TOK exhibition help Gurgaon", "TOK exhibition object selection and commentary"],
]);
cluster("gurgaon", "gurgaon-areas", "IB tutor Nirvana Country", "pillar: tutoring coverage in Nirvana Country and South City", [
  ["IB tutor South City 1 Gurgaon", "South City 1 family logistics"],
  ["IB tutor South City 2 Gurgaon", "South City 2 commute and scheduling"],
  ["IB tutor Dwarka Expressway Gurgaon", "fast-growing Dwarka Expressway catchment"],
]);
cluster("gurgaon", "gurgaon-schools", "IB tutor for Pathways World School students", "pillar: subject coaching matched to Pathways syllabus pacing", [
  ["IB tutor for Scottish High International School", "Scottish High's assessment calendar"],
  ["IB tutor for Heritage Xperiential Learning School", "Heritage's inquiry-based teaching style"],
  ["IB tutor for Lancers International School", "Lancers' DP subject offerings"],
  ["IB tutor for GD Goenka World School", "GD Goenka's IB cohort size and pacing"],
  ["IB tutor for The Shri Ram School Aravali", "Shri Ram Aravali's DP rigour"],
]);
cluster("gurgaon", "gurgaon-igcse", "IGCSE Maths tutor DLF Phase 2", "pillar: IGCSE Maths across DLF phases", [
  ["IGCSE Physics tutor Gurgaon", "IGCSE physics paper 6 practical skills"],
  ["IGCSE English tutor Gurgaon", "IGCSE English language and literature coaching"],
]);
cluster("gurgaon", "gurgaon-decisions", "how much does an IB tutor cost in Gurgaon", "pillar: fee ranges by subject, level and experience", [
  ["online vs home tutor for IB Gurgaon", "trade-offs for Gurgaon's traffic and travel time"],
  ["when to start IB tutoring in Grade 11 Gurgaon", "timing tutoring around the two-year DP calendar"],
  ["how to prepare for IB mock exams Gurgaon", "mock exam revision timetable"],
  ["signs your child needs an IB tutor Gurgaon", "early warning signs parents miss"],
]);

// ============================== DELHI-NCR (50) ==============================
cluster("delhi-ncr", "delhi-south", "IB tutor Vasant Vihar", "pillar: South Delhi tutoring hub (Vasant Vihar, GK, Saket)", [
  ["IB tutor Greater Kailash", "GK-1 and GK-2 family logistics"],
  ["IB tutor Saket Delhi", "Saket's school catchment and traffic"],
  ["IB tutor Chanakyapuri Delhi", "diplomatic-enclave scheduling needs"],
]);
cluster("delhi-ncr", "delhi-dwarka", "IGCSE tutor Dwarka Delhi", "pillar: West Delhi IGCSE coaching", [
  ["IB tutor Dwarka Delhi", "DP coaching for Dwarka's international schools"],
  ["IB Math tutor Dwarka Delhi", "Math AA/AI split for Dwarka students"],
]);
cluster("delhi-ncr", "delhi-math-aa", "IB Math AA HL tutor Delhi", "pillar: Math AA HL across Delhi's IB schools", [
  ["IB Math AA SL tutor Delhi", "SL pacing for Delhi DP students"],
  ["IB Math internal assessment help Delhi", "IA scoring criteria walkthrough"],
  ["IB Math past papers practice Delhi", "structured past-paper revision"],
]);
cluster("delhi-ncr", "delhi-math-ai", "IB Math AI HL tutor Delhi", "pillar: AI HL demand and school coverage in Delhi", [
  ["IB Math AI SL tutor Delhi", "AI SL exam technique"],
  ["choosing Math AA or AI Delhi parents guide", "decision framework before Grade 11 starts"],
]);
cluster("delhi-ncr", "delhi-physics", "IB Physics HL tutor Delhi", "pillar: Physics HL coaching across Delhi", [
  ["IB Physics SL tutor Delhi", "SL syllabus and lab coverage"],
]);
cluster("delhi-ncr", "delhi-chemistry", "IB Chemistry HL tutor Delhi", "pillar: Chemistry HL coaching for Delhi's DP schools", [
  ["IB Chemistry SL tutor Delhi", "SL chemistry syllabus weighting"],
]);
cluster("delhi-ncr", "delhi-economics", "IB Economics tutor Delhi", "pillar: Economics HL/SL coaching in Delhi", [
  ["IB Economics IA commentary Delhi", "three real-world commentary structure"],
  ["IGCSE Economics tutor Delhi", "IGCSE economics paper technique"],
]);
cluster("delhi-ncr", "delhi-myp-pyp", "IB MYP tutor Delhi", "pillar: MYP coaching for Delhi's international schools", [
  ["IB MYP personal project Delhi", "personal project supervision for Delhi students"],
  ["IB PYP tutor Delhi", "PYP exhibition and numeracy support"],
]);
cluster("delhi-ncr", "delhi-schools", "IB tutor for The British School New Delhi", "pillar: subject tutoring matched to British School's pacing", [
  ["IB tutor for American Embassy School Delhi", "AES's accelerated DP schedule"],
  ["IB tutor for Vasant Valley School Delhi", "Vasant Valley's IB cohort structure"],
  ["IB tutor for DPS International Saket", "DPS International's assessment calendar"],
]);
cluster("delhi-ncr", "noida-general", "IB tutor Noida Sector 50", "pillar: IB/IGCSE tutoring across Noida's main sectors", [
  ["IB tutor Noida Sector 62", "Sector 62 corporate-family scheduling"],
  ["IB tutor Sector 128 Noida", "Sector 128's newer international schools"],
  ["IGCSE tutors Noida Expressway", "Expressway catchment coverage"],
  ["IB tutor for Pathways School Noida", "Pathways Noida's DP offerings"],
  ["IB tutor for Genesis Global School Noida", "Genesis Global's assessment style"],
  ["IB Math tutor Noida", "Math AA/AI tutoring demand across Noida sectors"],
]);
cluster("delhi-ncr", "greater-noida", "IB tutor Greater Noida", "pillar: Greater Noida's growing IB/IGCSE demand", [
  ["IGCSE tutor Greater Noida", "IGCSE coaching for Greater Noida families"],
  ["IB Math tutor Greater Noida", "Math AA/AI coverage in Greater Noida"],
]);
cluster("delhi-ncr", "ghaziabad", "IB tutor Indirapuram Ghaziabad", "pillar: Indirapuram and Vaishali tutoring coverage", [
  ["IB tutor Vaishali Ghaziabad", "Vaishali's school catchment"],
  ["IB tutor Raj Nagar Extension Ghaziabad", "Raj Nagar Extension's travel-time realities"],
]);
cluster("delhi-ncr", "faridabad", "IB tutor Faridabad Sector 15", "pillar: Faridabad's IB and IGCSE tutoring coverage", [
  ["IB tutor Neharpar Faridabad", "Neharpar's newer school catchment"],
  ["IGCSE tutor Faridabad", "IGCSE coaching for Faridabad families"],
]);
cluster("delhi-ncr", "ncr-decisions", "best IB tutor in Delhi NCR", "pillar: how to choose across Delhi, Noida, Gurgaon and Ghaziabad", [
  ["online vs home tutor Delhi NCR", "trade-offs across NCR's spread-out geography"],
  ["how much does an IB tutor cost in Delhi NCR", "fee ranges across NCR cities"],
  ["when to start IB tutoring Delhi NCR", "timing tutoring around the DP calendar"],
  ["signs your child needs an IGCSE tutor Delhi NCR", "early warning signs across NCR schools"],
  ["IB vs IGCSE which is harder Delhi NCR parents guide", "comparing demands for NCR families choosing a board"],
]);

for (const c of ["gurgaon", "delhi-ncr"]) {
  const n = plan.filter((p) => p.country === c).length;
  console.log(`${c}: ${n} posts`);
}
fs.writeFileSync(new URL("./plan.json", import.meta.url), JSON.stringify(plan, null, 2));
console.log(`total: ${plan.length}`);
