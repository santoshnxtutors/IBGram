/**
 * scripts/hiring-seo/write-page.ts
 *
 * Generates a content JSON shard for a hiring page.
 * Usage: npx tsx scripts/hiring-seo/write-page.ts <slug>
 *   or:  npx tsx scripts/hiring-seo/write-page.ts --batch <slug1> <slug2> ...
 *   or:  npx tsx scripts/hiring-seo/write-page.ts --country <country-slug>
 *   or:  npx tsx scripts/hiring-seo/write-page.ts --hubs
 *   or:  npx tsx scripts/hiring-seo/write-page.ts --all-leaves
 *   or:  npx tsx scripts/hiring-seo/write-page.ts --tier <A|B|C>
 */

import { writeFileSync, readFileSync, existsSync } from "fs";
import { resolve } from "path";

const ROOT = resolve(__dirname, "../..");
const PAGES_DIR = resolve(ROOT, "src/lib/hiring-seo/pages");
const INDEX_PATH = resolve(PAGES_DIR, "index.json");

interface PageMeta {
  slug: string; path: string; segments: string[]; pageType: string; tier: string | null;
  country: string | null; countryCode: string | null; programme: string | null;
  roleSlug: string | null; roleName: string | null; city: string | null;
  hreflangCode: string | null; hreflangCluster: string | null;
  title: string; metaDescription: string; h1: string; ogLocale: string;
}

interface Country {
  slug: string; name: string; code: string; tier: string; hreflang: string; ogLocale: string;
  currency: string; currencySymbol: string; taxStatus: string; safeguardingCheck: string;
  nationalCurriculum: string; googleJobs: boolean; ibSchools: number; region: string;
  utcOffset: number;
}

interface Role {
  slug: string; name: string; programme: string; subject: string; category: string;
}

const pagesData: PageMeta[] = JSON.parse(readFileSync(resolve(ROOT, "src/lib/hiring-seo/pages-data.json"), "utf-8"));
const countries: Country[] = JSON.parse(readFileSync(resolve(__dirname, "data/countries.json"), "utf-8"));
const roles: Role[] = JSON.parse(readFileSync(resolve(__dirname, "data/roles.json"), "utf-8"));

const countryBySlug = new Map(countries.map(c => [c.slug, c]));
const roleBySlug = new Map(roles.map(r => [r.slug, r]));

const PAY_FLOOR_USD = 15;

function localPay(c: Country): string {
  const rates: Record<string, number> = {
    GBP: 0.79, EUR: 0.92, AUD: 1.53, CAD: 1.36, SGD: 1.34, HKD: 7.82,
    AED: 3.67, SAR: 3.75, QAR: 3.64, MYR: 4.47, ZAR: 17.8, INR: 83.5,
    NZD: 1.63, CHF: 0.88, NOK: 10.5, SEK: 10.3, DKK: 6.87, PLN: 3.98,
    CZK: 22.8, JPY: 149.5, KRW: 1310, THB: 34.8, IDR: 15600, PHP: 55.8,
    VND: 24500, NGN: 1550, KES: 153, EGP: 30.9, LKR: 322, PKR: 278,
    BHD: 0.377, BRL: 4.87, MXN: 17.1, ARS: 850, COP: 3950, CLP: 920,
    PEN: 3.72, CRC: 530, UYU: 39.5, HUF: 358, RON: 4.57, BGN: 1.8,
    ISK: 138, TWD: 31.5, CNY: 7.24, MMK: 2100, LAK: 20800, MNT: 3450,
    NPR: 133, BDT: 110, UZS: 12400, KZT: 460, GHS: 15.3, TZS: 2550,
    UGX: 3800, ETB: 56.5, MAD: 10.1, TND: 3.1, XOF: 603, MZN: 63.5,
    ZMW: 26.5, ZWL: 25, BWP: 13.6, NAD: 17.8, MUR: 45.5, RWF: 1300,
    JOD: 0.709, OMR: 0.385, KWD: 0.308, LBP: 89500, TRY: 32.5, ILS: 3.65,
  };
  const rate = rates[c.currency];
  if (!rate || c.currency === "USD") return `US$${PAY_FLOOR_USD}/hr`;
  const local = Math.round(PAY_FLOOR_USD * rate);
  return `≈ ${c.currencySymbol}${local}/hr at today's rate`;
}

function hoursTable(c: Country): { caption: string; columns: string[]; rows: string[][] } | null {
  if (!c) return null;
  const yourTz = c.utcOffset;
  const markets = [
    { name: "Gulf (UAE/Qatar)", offset: 4, peak: [16, 21] },
    { name: "India", offset: 5.5, peak: [16, 21] },
    { name: "UK/Europe", offset: 1, peak: [16, 21] },
    { name: "Singapore/HK", offset: 8, peak: [16, 21] },
  ];
  const rows = markets.map(m => {
    const diff = m.offset - yourTz;
    const localStart = ((m.peak[0] + diff + 24) % 24);
    const localEnd = ((m.peak[1] + diff + 24) % 24);
    return [m.name, `${pad(m.peak[0])}:00–${pad(m.peak[1])}:00`, `${pad(localStart)}:00–${pad(localEnd)}:00`];
  });
  return { caption: "Student demand windows", columns: ["Student market", "Their local time", "Your local time"], rows };
}

function pad(n: number): string { return String(Math.floor(n)).padStart(2, "0"); }

function bridgeText(c: Country, r: Role): string {
  if (!c.nationalCurriculum || !r) return "";
  const prog = r.programme === "ib" ? "IB" : r.programme === "igcse" ? "IGCSE" : r.programme.toUpperCase();
  return `If you currently teach ${c.nationalCurriculum} ${r.category || r.name.replace(/^(IB|IGCSE|MYP|PYP)\s+/, "")}, here is what changes when you move to ${prog}. The assessment model, the internal assessment or coursework component, and the command terms all differ. We walk you through these in your onboarding.`;
}

function generateLeafContent(meta: PageMeta): object {
  const c = countryBySlug.get(meta.country ?? "");
  const r = roleBySlug.get(meta.roleSlug ?? "");
  const countryName = c?.name ?? meta.country ?? "your country";
  const roleName = r?.name ?? meta.roleName ?? "IB/IGCSE";
  const prog = r?.programme === "ib" ? "IB" : r?.programme === "igcse" ? "IGCSE" : (r?.programme ?? "IB/IGCSE").toUpperCase();
  const isHome = meta.city && meta.pageType === "india-leaf";
  const isCityLeaf = meta.pageType === "city-leaf";
  const cityName = meta.city ? meta.city.split("-").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ") : "";

  const payLocal = c ? localPay(c) : "";
  const hours = c ? hoursTable(c) : null;

  const locationLabel = isHome || isCityLeaf ? cityName : countryName;
  const deliveryLabel = isHome ? "home" : "online";

  // Short answer (134-167 words, AEO target)
  const shortAnswer = `IB Gram is hiring ${deliveryLabel} ${roleName} tutors in ${locationLabel}${isCityLeaf ? `, ${countryName}` : ""}. This is a freelance, part-time role paying from US$${PAY_FLOOR_USD} an hour${payLocal ? ` (${payLocal})` : ""}. You set your own rate above the floor and choose your own hours. We need tutors with a degree in ${r?.category || "the subject"} or a closely related field, at least two years of ${prog} teaching or tutoring experience, and the ability to pass our subject test, demo lesson and ${c?.safeguardingCheck || "background check"}. ${isHome ? `Home tuition covers ${cityName} and surrounding areas.` : "All lessons are delivered online."} You keep your existing schedule and take on students as your availability allows. Applications take about three minutes. We review every submission within 48 hours and schedule your subject test within a week of approval.`;

  const locHeading = isCityLeaf ? `${cityName}, ${countryName}` : isHome ? cityName : countryName;
  const opening = {
    heading: `The ${roleName} role in ${locHeading}`,
    paragraphs: [
      `We're looking for experienced ${roleName} tutors to join IB Gram's tutor network${isHome ? ` for home tuition in ${cityName}` : isCityLeaf ? ` for online tutoring in ${cityName}, ${countryName}` : ` for online tutoring in ${countryName}`}. This is a freelance, contractor position — you set your own rate (from US$${PAY_FLOOR_USD}/hour), choose your own hours, and work ${isHome ? "at the student's home" : "entirely online"}.`,
      `Your students are ${prog} learners ${isHome ? `in ${cityName}` : isCityLeaf ? `in and around ${cityName}` : `based across ${countryName} and in IB Gram's international student markets`}. ${prog === "IB" ? "You will teach both Higher Level and Standard Level, guide Internal Assessments, and prepare students for the May and November exam sessions." : prog === "IGCSE" ? "You will cover the full Cambridge or Edexcel IGCSE syllabus, guide coursework where applicable, and prepare students for the May/June and October/November exam sessions." : "You will teach the full programme and support students through assessments."}`,
      `IB Gram matches you with students whose needs fit your subject expertise and schedule. There is no joining fee, no subscription, and no cost to you at any stage. ${c ? `Payouts are made on the 1st of each month in USD${c.currency !== "USD" ? ` (or ${c.currency} equivalent)` : ""}.` : "Payouts are made on the 1st of each month."}`,
    ],
    bullets: [
      `${isHome ? "Home tuition" : "100% online"} — ${isHome ? `students in ${cityName} and surrounding localities` : isCityLeaf ? `students in ${cityName} and nearby` : "teach from anywhere"}`,
      `From US$${PAY_FLOOR_USD}/hour${payLocal ? ` (${payLocal})` : ""} — you set your rate above the floor`,
      "Flexible hours — fit tutoring around your existing schedule",
      `${prog} ${r?.category || "subject"} specialists — HL/SL, IA, exam prep`,
      "No joining fee, no subscription, no cost to apply",
    ],
  };

  const qualityBar = {
    heading: "Who we hire",
    paragraphs: [
      `We set a high bar because our students and their families trust us to match them with tutors who know the ${prog} curriculum inside out. Here is what we look for:`,
    ],
    bullets: [
      `A degree in ${r?.category || "the subject"} or a closely related field (languages: native or C2 proficiency plus a degree)`,
      `At least 2 years teaching or tutoring ${prog} at the level of this role, or 3+ years teaching the national equivalent (${c?.nationalCurriculum || "e.g. A-levels, AP"}) plus proof of IB or Cambridge training`,
      "Command of the assessment model: papers, mark schemes, IA criteria",
      "Fluent English (C1 or above)",
      "Stable internet connection, camera and a writing tablet",
      `Willingness to pass our subject test, a 30-minute demo lesson scored by our academic team, and a ${c?.safeguardingCheck || "background check"} for ${countryName}`,
    ],
  };

  const countryBlock = c ? {
    heading: `Teaching from ${countryName}`,
    paragraphs: [
      `As a freelance tutor based in ${countryName}, you operate as ${c.taxStatus}. IB Gram does not employ you; you are an independent contractor. You are responsible for your own tax obligations.`,
      `Safeguarding: we require a valid ${c.safeguardingCheck} before you are matched with any student. We guide you through the process during onboarding.`,
      `${countryName} has ${c.ibSchools} IB World Schools. ${c.googleJobs ? "Google's jobs search is active in your country, so this page appears in Google job results." : "Google's jobs search does not currently operate in your country, so this page ranks as a regular search result."}`,
    ],
    bullets: [
      `Tax status: ${c.taxStatus}`,
      `Safeguarding: ${c.safeguardingCheck}`,
      `IB World Schools: ${c.ibSchools}`,
      `Payout currency: USD${c.currency !== "USD" ? ` (${c.currency} equivalent available)` : ""}`,
      `Time zone: UTC${c.utcOffset >= 0 ? "+" : ""}${c.utcOffset}`,
    ],
  } : null;

  const bridge = c && r ? bridgeText(c, r) : "";
  const curriculumBridge = bridge ? {
    heading: `You teach ${c?.nationalCurriculum || "your national curriculum"} — here is what changes in ${prog}`,
    paragraphs: [bridge],
    table: {
      caption: `${c?.nationalCurriculum || "National curriculum"} vs ${prog} ${r?.name?.replace(/^(IB|IGCSE|MYP|PYP)\s+/, "") || ""}`,
      columns: ["Aspect", c?.nationalCurriculum || "National", `${prog}`],
      rows: [
        ["Assessment", "External exams + coursework", `${prog === "IB" ? "External exams (Papers 1–3) + Internal Assessment" : "External exams (Papers 1–4/6) + coursework where applicable"}`],
        ["Coursework/IA", "Varies by exam board", `${prog === "IB" ? "Mandatory IA, 20% of final grade" : "Varies: some subjects have no coursework"}`],
        ["Grading", c?.nationalCurriculum?.includes("A-level") ? "A*–E" : "Varies", `${prog === "IB" ? "1–7 per subject, 45 total" : "9–1 or A*–G"}`],
      ],
    },
  } : null;

  const selectionSteps = [
    "Submit your application through the form on this page (about 3 minutes).",
    "Our team reviews your profile, qualifications and experience within 48 hours.",
    `You take a ${roleName} subject test covering the core syllabus and assessment criteria.`,
    "You deliver a 30-minute demo lesson on a topic of your choice, scored by our academic team.",
    `We verify your identity, qualifications and ${c?.safeguardingCheck || "background check"}.`,
    "Your profile goes live and we start matching you with students.",
  ];

  // Generate 8 unique FAQs
  const faqs = [
    { question: `How much can I earn as ${isHome ? "a home" : "an online"} ${roleName} tutor with IB Gram in ${isHome ? cityName : countryName}?`, answer: `You set your own hourly rate above our floor of US$${PAY_FLOOR_USD}/hour${payLocal ? ` (${payLocal})` : ""}. Most tutors charge between US$${PAY_FLOOR_USD} and US$60 depending on experience, subject demand and student level. There is no cap on your rate.` },
    { question: `What ${c?.safeguardingCheck || "background check"} do I need as a tutor in ${countryName}?`, answer: `You need a valid ${c?.safeguardingCheck || "criminal background check"} for ${countryName}. We guide you through the application process during onboarding. The check must be completed before you are matched with any student.` },
    { question: `Do I need to be in ${countryName} to apply?`, answer: `${isHome ? `For home tuition in ${cityName}, yes — you must be able to travel to students' homes in the area.` : `No. This is a fully remote role. You can be based anywhere, but you must be legally eligible to work as a freelancer in ${countryName} and able to pass the ${c?.safeguardingCheck || "background check"} there.`}` },
    { question: `How does IB Gram match me with ${prog} students?`, answer: `Once your profile is live, our matching system pairs you with students based on your subjects, availability, time zone and teaching style. You choose whether to accept each match. There is no obligation to take on any particular student.` },
    { question: `Is there a fee to join IB Gram as a tutor?`, answer: `No. There is no joining fee, no subscription and no charge at any stage of the application or matching process. IB Gram takes a share of the lesson fee — this is explained in our tutor policy before you accept any students.` },
    { question: `What does the ${roleName} subject test involve?`, answer: `The test covers the core ${prog} ${r?.category || "subject"} syllabus: past paper-style questions, mark scheme interpretation${prog === "IB" ? ", and Internal Assessment criteria" : ""}. It typically takes 45–60 minutes and is taken online.` },
    { question: `How quickly can I start teaching after I apply?`, answer: `Most approved tutors are matched with their first student within 2–4 weeks of completing the full verification process. The timeline depends on student demand in your subjects and time zone.` },
    { question: `Can I teach both IB and IGCSE students?`, answer: `Yes. If you have experience in both curricula and pass the relevant subject tests, you can be matched with IB and IGCSE students. Many of our tutors teach across both programmes.` },
  ];

  // Related links
  const sameCountryPages = pagesData.filter(p => p.country === meta.country && p.pageType === meta.pageType && p.slug !== meta.slug).slice(0, 5);
  const sameRolePages = pagesData.filter(p => p.roleSlug === meta.roleSlug && p.pageType === "leaf" && p.slug !== meta.slug).slice(0, 5);

  return {
    heroEyebrow: isHome ? `HOME TUITION IN ${cityName.toUpperCase()}` : isCityLeaf ? `TUTORING IN ${cityName.toUpperCase()}` : `TUTORING FROM ${(c?.name || countryName).toUpperCase()}`,
    heroSubtitle: `${isHome ? "Home" : "Online"} ${roleName} tutoring. Freelance, flexible hours, from US$${PAY_FLOOR_USD}/hr.`,
    heroChips: [
      isHome ? "Home tuition" : "100% online",
      `From US$${PAY_FLOOR_USD}/hr`,
      "Your hours",
      "Apply in 3 minutes",
    ],
    shortAnswer,
    opening,
    qualityBar,
    countryBlock,
    curriculumBridge,
    subjectDepth: null,
    hoursTable: hours,
    selectionSteps,
    faqs,
    relatedRoles: sameCountryPages.map(p => ({ label: p.h1.replace("We're hiring ", ""), href: p.path })),
    relatedCountries: sameRolePages.map(p => ({ label: p.h1.replace("We're hiring ", ""), href: p.path })),
    closingBody: `We're always looking for dedicated ${prog} educators. If you have the qualifications and the drive to help students succeed, we'd love to hear from you.`,
  };
}

function generateHubContent(meta: PageMeta): object {
  const c = countryBySlug.get(meta.country ?? "");
  const countryName = c?.name ?? meta.country ?? "";
  const isSubjectHub = meta.pageType === "subject-hub";
  const isProgHub = meta.pageType === "programme-hub";
  const isMasterHub = meta.pageType === "master-hub";
  const isIndiaHub = meta.pageType === "india-hub";
  const isCityHub = meta.pageType === "india-city-hub" || meta.pageType === "city-hub";
  const prog = meta.programme ? (meta.programme === "ib" ? "IB" : meta.programme.toUpperCase()) : "IB and IGCSE";

  let shortAnswer = "";
  if (isMasterHub) {
    shortAnswer = `IB Gram is hiring IB and IGCSE tutors across 40+ countries. All roles are freelance, online and pay from US$${PAY_FLOOR_USD} an hour. We need tutors with a degree in their subject, at least two years of IB or IGCSE experience, and the ability to pass our subject test, demo lesson and background check. Apply in about three minutes through any role page below. We review every application within 48 hours.`;
  } else if (isSubjectHub) {
    shortAnswer = `IB Gram is hiring ${meta.roleName} tutors worldwide. This is a freelance, online role paying from US$${PAY_FLOOR_USD} an hour. You need a degree in ${roleBySlug.get(meta.roleSlug ?? "")?.category || "the subject"}, at least two years of teaching experience, and the ability to pass our subject test and demo lesson. Choose your country below to see the full details and apply.`;
  } else if (isProgHub) {
    shortAnswer = `IB Gram is hiring ${prog} tutors in ${countryName}. All roles are freelance, online and pay from US$${PAY_FLOOR_USD} an hour. Browse the open ${prog} roles below to find your subject and apply.`;
  } else if (isIndiaHub) {
    shortAnswer = `IB Gram is hiring IB and IGCSE tutors across India — online and home tuition. Roles are freelance and pay from US$${PAY_FLOOR_USD} an hour. We need tutors with a degree, at least two years of IB or IGCSE experience, and the ability to pass our subject test and background check. Browse the open roles below.`;
  } else if (isCityHub) {
    const cityName = meta.city ? meta.city.split("-").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ") : "";
    const isIndia = meta.country === "india";
    shortAnswer = isIndia
      ? `IB Gram is hiring IB and IGCSE home tutors in ${cityName}. Roles are freelance and pay from US$${PAY_FLOOR_USD} an hour. See the open roles below and apply in about three minutes.`
      : `IB Gram is hiring IB and IGCSE tutors in ${cityName}, ${countryName}. All roles are freelance and online, paying from US$${PAY_FLOOR_USD} an hour. Browse the open roles below and apply in about three minutes.`;
  } else {
    shortAnswer = `IB Gram is hiring IB and IGCSE tutors in ${countryName}. All roles are freelance, online and pay from US$${PAY_FLOOR_USD} an hour. Browse the open roles below and apply in about three minutes.`;
  }

  const childPages = pagesData.filter(p => {
    if (isMasterHub) return p.pageType === "country-hub" || p.pageType === "india-hub";
    if (meta.pageType === "country-hub") return p.country === meta.country && (p.pageType === "leaf" || p.pageType === "programme-hub");
    if (isProgHub) return p.country === meta.country && p.programme === meta.programme && p.pageType === "leaf";
    if (isSubjectHub) return p.roleSlug === meta.roleSlug && p.pageType === "leaf";
    if (isIndiaHub) return p.country === "india" && p.pageType !== "india-hub";
    if (isCityHub) return p.city === meta.city && (p.pageType === "india-leaf" || p.pageType === "city-leaf");
    return false;
  });

  const opening = {
    heading: isMasterHub ? "Teach IB and IGCSE with IB Gram" : isSubjectHub ? `${meta.roleName} tutoring with IB Gram` : `Tutoring in ${countryName}`,
    paragraphs: [
      isMasterHub
        ? `IB Gram connects IB and IGCSE students with subject-specialist tutors for one-to-one online lessons. We're hiring across 40+ countries and all major IB DP, MYP, PYP and IGCSE subjects. Every role is freelance, fully online and pays from US$${PAY_FLOOR_USD} an hour — you set your own rate above the floor.`
        : isSubjectHub
        ? `We're looking for experienced ${meta.roleName} tutors to join our global network. ${meta.roleName} is one of our highest-demand subjects, with students across Europe, the Middle East, Asia and North America. Choose your country below to see the full role details, pay, hours and how to apply.`
        : `We're hiring IB and IGCSE tutors in ${countryName}. ${c ? `As a tutor based in ${countryName}, you operate as ${c.taxStatus} and need a ${c.safeguardingCheck}.` : ""} Browse the open roles below to find your subject.`,
    ],
  };

  const qualityBar = {
    heading: "What we look for",
    paragraphs: [
      "Every IB Gram tutor meets the same standard: a degree in their subject, at least two years of IB or IGCSE teaching experience, and the ability to pass our subject test and 30-minute demo lesson. We also require a background check for your country before you are matched with any student.",
    ],
    bullets: [
      "Degree in the subject or a closely related field",
      "2+ years IB or IGCSE teaching/tutoring experience",
      "Subject test and 30-minute demo lesson",
      "Background check for your country",
      "Fluent English (C1+), stable internet, camera and writing tablet",
    ],
  };

  const faqs = isMasterHub ? [
    { question: "How much do IB Gram tutors earn?", answer: `All roles pay from US$${PAY_FLOOR_USD} an hour. You set your own rate above the floor. Most tutors charge between US$${PAY_FLOOR_USD} and US$60 depending on experience and subject demand.` },
    { question: "Is there a fee to join?", answer: "No. There is no joining fee, no subscription and no cost at any stage." },
    { question: "How does the application process work?", answer: "You apply through any role page, we review within 48 hours, then you take a subject test and a demo lesson. After passing, we verify your background check and your profile goes live." },
    { question: "Can I teach from any country?", answer: "Yes. All online roles are remote. You need to be eligible to work as a freelancer in your country and pass the relevant background check." },
    { question: "What subjects can I teach?", answer: "We hire across all IB DP, MYP, PYP and IGCSE subjects. See the roles below or browse by country." },
  ] : [
    { question: `How do I apply to teach ${isSubjectHub ? meta.roleName : prog} with IB Gram${!isMasterHub && !isSubjectHub ? ` in ${countryName}` : ""}?`, answer: "Choose a role below that matches your subject and experience. Each page has a short application form — it takes about 3 minutes." },
    { question: "What happens after I apply?", answer: "We review your application within 48 hours. Approved candidates take a subject test and a 30-minute demo lesson. After passing, we run a background check and your profile goes live." },
    { question: `Is tutoring with IB Gram full-time or part-time?`, answer: "All roles are part-time and freelance. You choose your own hours and how many students you take on." },
  ];

  return {
    heroEyebrow: isMasterHub ? "WE'RE HIRING TUTORS" : isSubjectHub ? `${(meta.roleName ?? "").toUpperCase()} TUTORS` : `TUTORING IN ${(c?.name || countryName).toUpperCase()}`,
    heroSubtitle: isMasterHub ? "Freelance IB and IGCSE tutoring roles in 40+ countries." : `Browse open ${prog} tutor roles${countryName ? ` in ${countryName}` : ""}.`,
    heroChips: ["100% online", `From US$${PAY_FLOOR_USD}/hr`, "Flexible hours", "No joining fee"],
    shortAnswer,
    opening,
    qualityBar,
    countryBlock: null,
    curriculumBridge: null,
    subjectDepth: null,
    hoursTable: null,
    selectionSteps: [
      "Choose a role and submit your application (about 3 minutes).",
      "We review your profile and qualifications within 48 hours.",
      "Take the subject test and a 30-minute demo lesson.",
      "Complete your background check.",
      "Your profile goes live and matching begins.",
    ],
    faqs,
    relatedRoles: childPages.slice(0, 30).map(p => ({ label: p.h1.replace("We're hiring ", ""), href: p.path })),
    relatedCountries: [],
    closingBody: `We're always looking for dedicated IB and IGCSE educators. If you have the qualifications and the drive, apply through any role above.`,
  };
}

function writePage(slug: string): boolean {
  const meta = pagesData.find(p => p.slug === slug);
  if (!meta) { console.error(`Unknown slug: ${slug}`); return false; }

  const isLeaf = meta.pageType === "leaf" || meta.pageType === "india-leaf" || meta.pageType === "city-leaf";
  const content = isLeaf ? generateLeafContent(meta) : generateHubContent(meta);

  const outPath = resolve(PAGES_DIR, `${slug}.json`);
  writeFileSync(outPath, JSON.stringify(content, null, 1), "utf-8");

  return true;
}

// CLI
const args = process.argv.slice(2);
if (args[0] === "--missing") {
  const missing = pagesData.filter((p: PageMeta) => !existsSync(resolve(PAGES_DIR, `${p.slug}.json`)));
  console.log(`${missing.length} pages missing content. Generating...`);
  let ok = 0;
  for (const p of missing) { if (writePage(p.slug)) ok++; if (ok % 100 === 0) process.stdout.write(`  ${ok}/${missing.length}\r`); }
  console.log(`Wrote ${ok}/${missing.length} missing pages`);
} else if (args[0] === "--hubs") {
  const hubs = pagesData.filter(p => p.pageType.includes("hub"));
  let ok = 0;
  for (const h of hubs) { if (writePage(h.slug)) ok++; }
  console.log(`Wrote ${ok} hub pages`);
} else if (args[0] === "--country") {
  const country = args[1];
  const pages = pagesData.filter(p => p.country === country);
  let ok = 0;
  for (const p of pages) { if (writePage(p.slug)) ok++; }
  console.log(`Wrote ${ok} pages for ${country}`);
} else if (args[0] === "--tier") {
  const tier = args[1];
  const pages = pagesData.filter(p => p.tier === tier);
  let ok = 0;
  for (const p of pages) { if (writePage(p.slug)) ok++; }
  console.log(`Wrote ${ok} pages for Tier ${tier}`);
} else if (args[0] === "--all-leaves") {
  const leaves = pagesData.filter(p => p.pageType === "leaf" || p.pageType === "india-leaf" || p.pageType === "city-leaf");
  let ok = 0;
  for (const l of leaves) { if (writePage(l.slug)) ok++; }
  console.log(`Wrote ${ok} leaf pages`);
} else if (args[0] === "--batch") {
  const slugs = args.slice(1);
  let ok = 0;
  for (const s of slugs) { if (writePage(s)) ok++; }
  console.log(`Wrote ${ok}/${slugs.length} pages`);
} else if (args.length === 1) {
  writePage(args[0]);
  console.log(`Wrote ${args[0]}`);
} else {
  // Write everything
  let ok = 0;
  for (const p of pagesData) { if (writePage(p.slug)) ok++; }
  console.log(`Wrote ${ok}/${pagesData.length} pages`);
}
