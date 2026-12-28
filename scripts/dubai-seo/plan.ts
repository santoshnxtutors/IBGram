/**
 * Generates pages-data.json and writer briefs for 200+ Dubai head-term SEO pages.
 *
 *   npx tsx scripts/dubai-seo/plan.ts            write src/lib/dubai-seo/pages-data.json
 *   npx tsx scripts/dubai-seo/plan.ts --briefs   write tmp/dubai-seo/briefs/<slug>.json
 *   npx tsx scripts/dubai-seo/plan.ts --report   print counts without writing
 *
 * These pages live at the ROOT level (e.g. /ib-tutor-dubai/) and route through
 * the [gurgaonSlug] catch-all, NOT under /uae/. They target the exact search
 * queries Google users type — competitors rank with these exact-match URLs.
 *
 * Content is written by agents (via build.ts or a workflow) into
 * tmp/dubai-seo/agent-out/<slug>.json and then compiled into shards.
 */

import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const OUT = join(ROOT, "src", "lib", "dubai-seo", "pages-data.json");
const BRIEFS_DIR = join(ROOT, "tmp", "dubai-seo", "briefs");

/* ------------------------------------------------------------------ */
/* Page definitions                                                    */
/* ------------------------------------------------------------------ */

interface PageDef {
  slug: string;
  kind: "head-term" | "subject" | "subject-level" | "area" | "school" | "long-tail";
  board: "IB" | "IGCSE" | "IB + IGCSE";
  subject: string;
  level: string;
  city: string;
  area: string;
  school: string;
  primaryKeyword: string;
  h1: string;
  title: string;
  metaDescription: string;
  uniqueAngle: string;
}

const DUBAI_SCHOOLS = [
  { slug: "gems", name: "GEMS Education", full: "GEMS World Academy, GEMS Wellington, GEMS Dubai American Academy" },
  { slug: "repton", name: "Repton School Dubai", full: "Repton School Dubai (Al Barsha, Nad Al Sheba)" },
  { slug: "dubai-college", name: "Dubai College", full: "Dubai College (Al Sufouh)" },
  { slug: "desc", name: "Dubai English Speaking College", full: "DESSC (Academic City)" },
  { slug: "nord-anglia", name: "Nord Anglia International School", full: "Nord Anglia International School Dubai (Al Barsha South)" },
  { slug: "greenfield", name: "Greenfield International School", full: "Greenfield International School (Dubai Investments Park)" },
  { slug: "raffles", name: "Raffles World Academy", full: "Raffles World Academy (Umm Suqeim)" },
  { slug: "choueifat", name: "SABIS International School", full: "International School of Choueifat Dubai" },
  { slug: "wellington", name: "Wellington International School", full: "Wellington International School (Al Sufouh)" },
  { slug: "kings", name: "Kings' School Dubai", full: "The Kings' School (Umm Suqeim, Al Barsha)" },
];

const DUBAI_AREAS = [
  { slug: "dubai-marina", name: "Dubai Marina" },
  { slug: "jumeirah", name: "Jumeirah" },
  { slug: "downtown-dubai", name: "Downtown Dubai" },
  { slug: "palm-jumeirah", name: "Palm Jumeirah" },
  { slug: "business-bay", name: "Business Bay" },
  { slug: "jlt", name: "JLT (Jumeirah Lake Towers)" },
  { slug: "arabian-ranches", name: "Arabian Ranches" },
  { slug: "al-barsha", name: "Al Barsha" },
  { slug: "deira", name: "Deira" },
  { slug: "bur-dubai", name: "Bur Dubai" },
  { slug: "silicon-oasis", name: "Dubai Silicon Oasis" },
  { slug: "sports-city", name: "Dubai Sports City" },
  { slug: "motor-city", name: "Motor City" },
  { slug: "international-city", name: "International City" },
  { slug: "discovery-gardens", name: "Discovery Gardens" },
  { slug: "al-quoz", name: "Al Quoz" },
  { slug: "mirdif", name: "Mirdif" },
  { slug: "al-nahda", name: "Al Nahda" },
  { slug: "emirates-hills", name: "Emirates Hills" },
  { slug: "springs", name: "The Springs" },
  { slug: "meadows", name: "The Meadows" },
  { slug: "green-community", name: "Green Community" },
  { slug: "knowledge-village", name: "Knowledge Village" },
  { slug: "academic-city", name: "Dubai Academic City" },
  { slug: "dubai-hills", name: "Dubai Hills Estate" },
  { slug: "town-square", name: "Town Square" },
  { slug: "damac-hills", name: "DAMAC Hills" },
  { slug: "al-furjan", name: "Al Furjan" },
  { slug: "al-warqa", name: "Al Warqa" },
  { slug: "al-rashidiya", name: "Al Rashidiya" },
  { slug: "umm-suqeim", name: "Umm Suqeim" },
];

const IB_SUBJECTS = [
  { slug: "math", name: "Mathematics", full: "Mathematics: Analysis and Approaches" },
  { slug: "physics", name: "Physics", full: "Physics" },
  { slug: "chemistry", name: "Chemistry", full: "Chemistry" },
  { slug: "biology", name: "Biology", full: "Biology" },
  { slug: "english", name: "English", full: "English A: Language and Literature" },
  { slug: "economics", name: "Economics", full: "Economics" },
  { slug: "business", name: "Business Management", full: "Business Management" },
  { slug: "history", name: "History", full: "History" },
  { slug: "psychology", name: "Psychology", full: "Psychology" },
  { slug: "computer-science", name: "Computer Science", full: "Computer Science" },
  { slug: "french", name: "French", full: "French B" },
  { slug: "spanish", name: "Spanish", full: "Spanish B" },
  { slug: "geography", name: "Geography", full: "Geography" },
  { slug: "tok", name: "TOK", full: "Theory of Knowledge" },
  { slug: "extended-essay", name: "Extended Essay", full: "Extended Essay" },
  { slug: "math-aa", name: "Math AA", full: "Mathematics: Analysis and Approaches" },
  { slug: "math-ai", name: "Math AI", full: "Mathematics: Applications and Interpretation" },
];

const IGCSE_SUBJECTS = [
  { slug: "math", name: "Mathematics", full: "IGCSE Mathematics (0580/0980)" },
  { slug: "physics", name: "Physics", full: "IGCSE Physics (0625/0972)" },
  { slug: "chemistry", name: "Chemistry", full: "IGCSE Chemistry (0620/0971)" },
  { slug: "biology", name: "Biology", full: "IGCSE Biology (0610/0970)" },
  { slug: "english", name: "English", full: "IGCSE English Language (0500/0990)" },
  { slug: "economics", name: "Economics", full: "IGCSE Economics (0455)" },
  { slug: "business", name: "Business Studies", full: "IGCSE Business Studies (0450)" },
  { slug: "computer-science", name: "Computer Science", full: "IGCSE Computer Science (0478)" },
];

const HL_SL_SUBJECTS = [
  { slug: "math", name: "Mathematics" },
  { slug: "physics", name: "Physics" },
  { slug: "chemistry", name: "Chemistry" },
  { slug: "biology", name: "Biology" },
  { slug: "english", name: "English" },
  { slug: "economics", name: "Economics" },
  { slug: "business", name: "Business Management" },
  { slug: "history", name: "History" },
  { slug: "psychology", name: "Psychology" },
  { slug: "computer-science", name: "Computer Science" },
  { slug: "french", name: "French" },
  { slug: "spanish", name: "Spanish" },
  { slug: "geography", name: "Geography" },
];

function page(
  slug: string,
  kind: PageDef["kind"],
  opts: Partial<Omit<PageDef, "slug" | "kind">> & { primaryKeyword: string; h1: string; title: string; metaDescription: string },
): PageDef {
  return {
    slug,
    kind,
    board: opts.board ?? "IB",
    subject: opts.subject ?? "",
    level: opts.level ?? "",
    city: opts.city ?? "Dubai",
    area: opts.area ?? "",
    school: opts.school ?? "",
    primaryKeyword: opts.primaryKeyword,
    h1: opts.h1,
    title: opts.title,
    metaDescription: opts.metaDescription,
    uniqueAngle: opts.uniqueAngle ?? "",
  };
}

function buildPages(): PageDef[] {
  const pages: PageDef[] = [];

  // ---- HEAD TERMS (20) ----
  const headTerms: Array<{ slug: string; keyword: string; h1: string; title: string; desc: string; board: PageDef["board"]; city: string; angle: string }> = [
    { slug: "ib-tutor-dubai", keyword: "IB tutor in Dubai", h1: "IB Tutor in Dubai", title: "IB Tutor Dubai | Online IB DP & IGCSE Tutoring in Dubai", desc: "Find an experienced IB tutor in Dubai for one-to-one online lessons in IB DP and MYP subjects. Free trial lesson, matched by syllabus. Book today.", board: "IB", city: "Dubai", angle: "Service page matching the head term exactly — show real tutors, Dubai school names, AED pricing" },
    { slug: "ib-tutor-abu-dhabi", keyword: "IB tutor in Abu Dhabi", h1: "IB Tutor in Abu Dhabi", title: "IB Tutor Abu Dhabi | Online IB Tutoring", desc: "One-to-one IB tutor in Abu Dhabi for Diploma, MYP and IGCSE students. Matched by subject and level. Free trial lesson.", board: "IB", city: "Abu Dhabi", angle: "ADEK-regulated schools, Abu Dhabi IB landscape" },
    { slug: "ib-tutor-sharjah", keyword: "IB tutor in Sharjah", h1: "IB Tutor in Sharjah", title: "IB Tutor Sharjah | Online IB & IGCSE Tutoring", desc: "Expert IB tutor in Sharjah for Diploma and MYP students. Online one-to-one lessons timed to Gulf Standard Time.", board: "IB", city: "Sharjah", angle: "SPEA-regulated schools, Sharjah-specific IB schools" },
    { slug: "ib-tutor-ajman", keyword: "IB tutor in Ajman", h1: "IB Tutor in Ajman", title: "IB Tutor Ajman | Online IB Tutoring", desc: "Find an IB tutor in Ajman for one-to-one online lessons. Diploma, MYP and IGCSE subjects covered.", board: "IB", city: "Ajman", angle: "Smaller emirate, fewer IB schools, online solves the gap" },
    { slug: "ib-tutor-al-ain", keyword: "IB tutor in Al Ain", h1: "IB Tutor in Al Ain", title: "IB Tutor Al Ain | Online IB & IGCSE Tutoring", desc: "Experienced IB tutor in Al Ain for Diploma and MYP students. One-to-one online lessons, free trial.", board: "IB", city: "Al Ain", angle: "ADEK-regulated, Al Ain IB schools" },
    { slug: "ib-tutor-ras-al-khaimah", keyword: "IB tutor in Ras Al Khaimah", h1: "IB Tutor in Ras Al Khaimah", title: "IB Tutor Ras Al Khaimah | Online IB Tutoring", desc: "One-to-one IB tutor in Ras Al Khaimah. Online lessons for Diploma and MYP students, matched by subject.", board: "IB", city: "Ras Al Khaimah", angle: "RAK DoK schools, limited local tutor pool — online fills the gap" },
    { slug: "ib-tutor-fujairah", keyword: "IB tutor in Fujairah", h1: "IB Tutor in Fujairah", title: "IB Tutor Fujairah | Online IB Tutoring", desc: "Find an IB tutor in Fujairah for online one-to-one lessons. Diploma, MYP and IGCSE subjects.", board: "IB", city: "Fujairah", angle: "East-coast emirate, MoE-regulated, smallest IB market" },
    { slug: "igcse-tutor-dubai", keyword: "IGCSE tutor in Dubai", h1: "IGCSE Tutor in Dubai", title: "IGCSE Tutor Dubai | Online Cambridge & Edexcel Tutoring", desc: "Expert IGCSE tutor in Dubai for Cambridge and Edexcel syllabuses. One-to-one online lessons, free trial.", board: "IGCSE", city: "Dubai", angle: "IGCSE-specific — Cambridge 0580/0625 codes, Edexcel, KHDA schools offering IGCSE" },
    { slug: "igcse-tutor-abu-dhabi", keyword: "IGCSE tutor in Abu Dhabi", h1: "IGCSE Tutor in Abu Dhabi", title: "IGCSE Tutor Abu Dhabi | Cambridge & Edexcel Tutoring", desc: "One-to-one IGCSE tutor in Abu Dhabi for Cambridge and Edexcel students. Online lessons, free trial.", board: "IGCSE", city: "Abu Dhabi", angle: "ADEK IGCSE schools, Abu Dhabi British-curriculum landscape" },
    { slug: "ib-tutoring-dubai", keyword: "IB tutoring in Dubai", h1: "IB Tutoring in Dubai", title: "IB Tutoring Dubai | One-to-One Online IB Tuition", desc: "IB tutoring in Dubai delivered one-to-one online. DP, MYP and IGCSE subjects, matched by syllabus. Free trial lesson.", board: "IB", city: "Dubai", angle: "Tutoring-as-service angle — process, matching, outcomes" },
    { slug: "ib-tutoring-uae", keyword: "IB tutoring in the UAE", h1: "IB Tutoring in the UAE", title: "IB Tutoring UAE | Online IB Tuition Across the Emirates", desc: "IB tutoring across the UAE — Dubai, Abu Dhabi, Sharjah and all emirates. One-to-one online lessons matched by subject.", board: "IB", city: "UAE", angle: "Pan-UAE service, link to all emirate pages" },
    { slug: "ib-tutoring-abu-dhabi", keyword: "IB tutoring in Abu Dhabi", h1: "IB Tutoring in Abu Dhabi", title: "IB Tutoring Abu Dhabi | Online IB Tuition", desc: "IB tutoring in Abu Dhabi for Diploma and MYP students. One-to-one online lessons, free trial.", board: "IB", city: "Abu Dhabi", angle: "Abu Dhabi tutoring market, ADEK landscape" },
    { slug: "ib-dp-tutor-dubai", keyword: "IB DP tutor in Dubai", h1: "IB DP Tutor in Dubai", title: "IB DP Tutor Dubai | Diploma Programme Tutoring", desc: "Specialist IB DP tutor in Dubai for Diploma Programme students. HL and SL subjects, IA support, exam prep.", board: "IB", city: "Dubai", angle: "DP-specific — IA deadlines, exam windows, TOK/EE, Dubai DP schools" },
    { slug: "ib-myp-tutor-dubai", keyword: "IB MYP tutor in Dubai", h1: "IB MYP Tutor in Dubai", title: "IB MYP Tutor Dubai | Middle Years Programme Tutoring", desc: "IB MYP tutor in Dubai for Years 7-11. One-to-one online lessons covering all MYP criteria and Personal Project.", board: "IB", city: "Dubai", angle: "MYP-specific — criteria A-D, eAssessment, Personal Project" },
    { slug: "best-ib-tutors-dubai", keyword: "best IB tutors in Dubai", h1: "Best IB Tutors in Dubai", title: "Best IB Tutors in Dubai 2027 | Top-Rated IB Tutoring", desc: "Find the best IB tutors in Dubai for 2027. Vetted, subject-specialist tutors for DP, MYP and IGCSE. Free trial.", board: "IB + IGCSE", city: "Dubai", angle: "Listicle/comparison format — what makes a tutor 'best', vetting criteria" },
    { slug: "best-ib-tutors-uae", keyword: "best IB tutors in the UAE", h1: "Best IB Tutors in the UAE", title: "Best IB Tutors in the UAE 2027 | Top IB Tutoring", desc: "Find the best IB tutors across the UAE — Dubai, Abu Dhabi, Sharjah. Vetted subject specialists, free trial.", board: "IB + IGCSE", city: "UAE", angle: "Pan-UAE comparison, link to emirate-specific pages" },
    { slug: "online-ib-tutor-dubai", keyword: "online IB tutor in Dubai", h1: "Online IB Tutor in Dubai", title: "Online IB Tutor Dubai | Live One-to-One IB Lessons", desc: "Online IB tutor for Dubai students. Live one-to-one lessons in Gulf Standard Time for DP, MYP and IGCSE.", board: "IB", city: "Dubai", angle: "Online-first — Studio platform, whiteboard, no commute" },
    { slug: "online-igcse-tutor-dubai", keyword: "online IGCSE tutor in Dubai", h1: "Online IGCSE Tutor in Dubai", title: "Online IGCSE Tutor Dubai | Live Cambridge & Edexcel Lessons", desc: "Online IGCSE tutor for Dubai students. Live one-to-one lessons for Cambridge and Edexcel syllabuses.", board: "IGCSE", city: "Dubai", angle: "Online IGCSE-specific — Cambridge codes, Edexcel, digital delivery" },
    { slug: "ib-exam-help-dubai", keyword: "IB exam help in Dubai", h1: "IB Exam Help in Dubai", title: "IB Exam Help Dubai | IB Exam Preparation & Revision", desc: "IB exam help in Dubai — revision, past papers, exam technique for DP students. One-to-one online sessions.", board: "IB", city: "Dubai", angle: "Exam prep — May/November windows, past papers, Paper 3 technique" },
    { slug: "igcse-exam-help-dubai", keyword: "IGCSE exam help in Dubai", h1: "IGCSE Exam Help in Dubai", title: "IGCSE Exam Help Dubai | IGCSE Exam Preparation", desc: "IGCSE exam help in Dubai — revision, past papers, exam technique for Cambridge and Edexcel students.", board: "IGCSE", city: "Dubai", angle: "IGCSE exam prep — June/November sessions, component weighting" },
  ];

  for (const t of headTerms) {
    pages.push(page(t.slug, "head-term", { primaryKeyword: t.keyword, h1: t.h1, title: t.title, metaDescription: t.desc, board: t.board, city: t.city, uniqueAngle: t.angle }));
  }

  // ---- SUBJECT × DUBAI (IB: 17 subjects) ----
  for (const s of IB_SUBJECTS) {
    pages.push(page(`ib-${s.slug}-tutor-dubai`, "subject", {
      board: "IB", subject: s.full, city: "Dubai",
      primaryKeyword: `IB ${s.name} tutor in Dubai`,
      h1: `IB ${s.name} Tutor in Dubai`,
      title: `IB ${s.name} Tutor Dubai | Online ${s.name} Tutoring`,
      metaDescription: `Expert IB ${s.name} tutor in Dubai for DP students. One-to-one online lessons covering ${s.full}. Free trial.`,
      uniqueAngle: `${s.name}-specific syllabus detail, common Dubai student mistakes in ${s.name}, paper breakdown`,
    }));
  }

  // ---- SUBJECT × DUBAI (IGCSE: 8 subjects) ----
  for (const s of IGCSE_SUBJECTS) {
    pages.push(page(`igcse-${s.slug}-tutor-dubai`, "subject", {
      board: "IGCSE", subject: s.full, city: "Dubai",
      primaryKeyword: `IGCSE ${s.name} tutor in Dubai`,
      h1: `IGCSE ${s.name} Tutor in Dubai`,
      title: `IGCSE ${s.name} Tutor Dubai | Cambridge ${s.name} Tutoring`,
      metaDescription: `IGCSE ${s.name} tutor in Dubai for Cambridge students. ${s.full} syllabus covered one-to-one online.`,
      uniqueAngle: `IGCSE ${s.name} syllabus codes, component weighting, Dubai schools offering this`,
    }));
  }

  // ---- SUBJECT × ABU DHABI (top 10 IB + 5 IGCSE) ----
  for (const s of IB_SUBJECTS.slice(0, 10)) {
    pages.push(page(`ib-${s.slug}-tutor-abu-dhabi`, "subject", {
      board: "IB", subject: s.full, city: "Abu Dhabi",
      primaryKeyword: `IB ${s.name} tutor in Abu Dhabi`,
      h1: `IB ${s.name} Tutor in Abu Dhabi`,
      title: `IB ${s.name} Tutor Abu Dhabi | Online Tutoring`,
      metaDescription: `IB ${s.name} tutor in Abu Dhabi for Diploma students. One-to-one online lessons, free trial.`,
      uniqueAngle: `Abu Dhabi ${s.name} tutoring, ADEK schools offering IB ${s.name}`,
    }));
  }
  for (const s of IGCSE_SUBJECTS.slice(0, 5)) {
    pages.push(page(`igcse-${s.slug}-tutor-abu-dhabi`, "subject", {
      board: "IGCSE", subject: s.full, city: "Abu Dhabi",
      primaryKeyword: `IGCSE ${s.name} tutor in Abu Dhabi`,
      h1: `IGCSE ${s.name} Tutor in Abu Dhabi`,
      title: `IGCSE ${s.name} Tutor Abu Dhabi | Cambridge Tutoring`,
      metaDescription: `IGCSE ${s.name} tutor in Abu Dhabi. One-to-one online lessons for Cambridge students.`,
      uniqueAngle: `Abu Dhabi IGCSE ${s.name}, ADEK British-curriculum schools`,
    }));
  }

  // ---- SUBJECT × LEVEL × DUBAI (HL + SL for all 13 subjects = 26 pages) ----
  for (const s of HL_SL_SUBJECTS) {
    pages.push(page(`ib-${s.slug}-hl-tutor-dubai`, "subject-level", {
      board: "IB", subject: `${s.name} HL`, level: "Higher Level", city: "Dubai",
      primaryKeyword: `IB ${s.name} HL tutor in Dubai`,
      h1: `IB ${s.name} HL Tutor in Dubai`,
      title: `IB ${s.name} HL Tutor Dubai | Higher Level Tutoring`,
      metaDescription: `IB ${s.name} Higher Level tutor in Dubai. One-to-one online lessons for DP HL students. Free trial.`,
      uniqueAngle: `HL-specific depth — Paper 3, IA, extended topics unique to Higher Level ${s.name}`,
    }));
    pages.push(page(`ib-${s.slug}-sl-tutor-dubai`, "subject-level", {
      board: "IB", subject: `${s.name} SL`, level: "Standard Level", city: "Dubai",
      primaryKeyword: `IB ${s.name} SL tutor in Dubai`,
      h1: `IB ${s.name} SL Tutor in Dubai`,
      title: `IB ${s.name} SL Tutor Dubai | Standard Level Tutoring`,
      metaDescription: `IB ${s.name} Standard Level tutor in Dubai. One-to-one online lessons for DP SL students. Free trial.`,
      uniqueAngle: `SL-specific — Paper 1+2 focus, no Paper 3, common SL-specific gaps in ${s.name}`,
    }));
  }

  // ---- DUBAI AREAS (31 IB + 5 IGCSE for top areas = 36) ----
  for (const a of DUBAI_AREAS) {
    pages.push(page(`ib-tutor-${a.slug}`, "area", {
      board: "IB", city: "Dubai", area: a.name,
      primaryKeyword: `IB tutor in ${a.name}`,
      h1: `IB Tutor in ${a.name}, Dubai`,
      title: `IB Tutor ${a.name} Dubai | Online IB Tutoring`,
      metaDescription: `Find an IB tutor for families in ${a.name}, Dubai. One-to-one online lessons for DP, MYP and IGCSE students.`,
      uniqueAngle: `${a.name}-specific: nearby IB schools, family demographics, commute-free online alternative`,
    }));
  }
  // IGCSE for top 5 areas
  for (const a of DUBAI_AREAS.slice(0, 5)) {
    pages.push(page(`igcse-tutor-${a.slug}`, "area", {
      board: "IGCSE", city: "Dubai", area: a.name,
      primaryKeyword: `IGCSE tutor in ${a.name}`,
      h1: `IGCSE Tutor in ${a.name}, Dubai`,
      title: `IGCSE Tutor ${a.name} Dubai | Cambridge Tutoring`,
      metaDescription: `IGCSE tutor for families in ${a.name}, Dubai. One-to-one online lessons for Cambridge and Edexcel students.`,
      uniqueAngle: `IGCSE-specific for ${a.name} — nearby British-curriculum schools`,
    }));
  }

  // ---- SCHOOL-SPECIFIC (10 IB + 10 IGCSE = 20) ----
  for (const s of DUBAI_SCHOOLS) {
    pages.push(page(`ib-tutor-${s.slug}-dubai`, "school", {
      board: "IB", city: "Dubai", school: s.full,
      primaryKeyword: `IB tutor for ${s.name} students`,
      h1: `IB Tutor for ${s.name} Students in Dubai`,
      title: `IB Tutor ${s.name} Dubai | ${s.name} IB Tutoring`,
      metaDescription: `IB tutor for ${s.name} students in Dubai. One-to-one online lessons matched to the school's IB programme. Free trial.`,
      uniqueAngle: `${s.name}-specific: which IB subjects the school offers, its DP cohort size, its curriculum structure`,
    }));
    pages.push(page(`igcse-tutor-${s.slug}-dubai`, "school", {
      board: "IGCSE", city: "Dubai", school: s.full,
      primaryKeyword: `IGCSE tutor for ${s.name} students`,
      h1: `IGCSE Tutor for ${s.name} Students in Dubai`,
      title: `IGCSE Tutor ${s.name} Dubai | ${s.name} IGCSE Tutoring`,
      metaDescription: `IGCSE tutor for ${s.name} students in Dubai. Cambridge syllabus covered one-to-one online.`,
      uniqueAngle: `${s.name} IGCSE curriculum, which IGCSE subjects the school runs`,
    }));
  }

  // ---- SUBJECT × SHARJAH (top 5 IB) ----
  for (const s of IB_SUBJECTS.slice(0, 5)) {
    pages.push(page(`ib-${s.slug}-tutor-sharjah`, "subject", {
      board: "IB", subject: s.full, city: "Sharjah",
      primaryKeyword: `IB ${s.name} tutor in Sharjah`,
      h1: `IB ${s.name} Tutor in Sharjah`,
      title: `IB ${s.name} Tutor Sharjah | Online Tutoring`,
      metaDescription: `IB ${s.name} tutor in Sharjah for Diploma students. One-to-one online lessons, free trial.`,
      uniqueAngle: `Sharjah ${s.name} tutoring, SPEA-regulated IB schools`,
    }));
  }

  // ---- SUBJECT × AL AIN (top 5 IB) ----
  for (const s of IB_SUBJECTS.slice(0, 5)) {
    pages.push(page(`ib-${s.slug}-tutor-al-ain`, "subject", {
      board: "IB", subject: s.full, city: "Al Ain",
      primaryKeyword: `IB ${s.name} tutor in Al Ain`,
      h1: `IB ${s.name} Tutor in Al Ain`,
      title: `IB ${s.name} Tutor Al Ain | Online Tutoring`,
      metaDescription: `IB ${s.name} tutor in Al Ain for Diploma students. One-to-one online lessons, free trial.`,
      uniqueAngle: `Al Ain ${s.name} tutoring, ADEK-regulated IB schools`,
    }));
  }

  // ---- IGCSE × SHARJAH (top 5) ----
  for (const s of IGCSE_SUBJECTS.slice(0, 5)) {
    pages.push(page(`igcse-${s.slug}-tutor-sharjah`, "subject", {
      board: "IGCSE", subject: s.full, city: "Sharjah",
      primaryKeyword: `IGCSE ${s.name} tutor in Sharjah`,
      h1: `IGCSE ${s.name} Tutor in Sharjah`,
      title: `IGCSE ${s.name} Tutor Sharjah | Cambridge Tutoring`,
      metaDescription: `IGCSE ${s.name} tutor in Sharjah. One-to-one online lessons for Cambridge students.`,
      uniqueAngle: `Sharjah IGCSE ${s.name}, SPEA British-curriculum schools`,
    }));
  }

  // ---- Additional Dubai head-terms (5 more for RAK, Ajman combos) ----
  const extraHeadTerms = [
    { slug: "igcse-tutor-sharjah", keyword: "IGCSE tutor in Sharjah", h1: "IGCSE Tutor in Sharjah", title: "IGCSE Tutor Sharjah | Cambridge Tutoring", desc: "IGCSE tutor in Sharjah for Cambridge and Edexcel students. One-to-one online lessons.", board: "IGCSE" as const, city: "Sharjah" },
    { slug: "ib-tutor-umm-al-quwain", keyword: "IB tutor in Umm Al Quwain", h1: "IB Tutor in Umm Al Quwain", title: "IB Tutor Umm Al Quwain | Online Tutoring", desc: "IB tutor in Umm Al Quwain for Diploma and MYP students. One-to-one online.", board: "IB" as const, city: "Umm Al Quwain" },
    { slug: "ib-private-tutor-dubai", keyword: "IB private tutor in Dubai", h1: "IB Private Tutor in Dubai", title: "IB Private Tutor Dubai | One-to-One IB Tutoring", desc: "Private IB tutor in Dubai for one-to-one Diploma, MYP and IGCSE lessons online.", board: "IB" as const, city: "Dubai" },
    { slug: "ib-home-tutor-dubai", keyword: "IB home tutor in Dubai", h1: "IB Home Tutor in Dubai", title: "IB Home Tutor Dubai | Online IB Home Tutoring", desc: "IB home tutor for Dubai families. Live online lessons from home — no commute, same syllabus expertise.", board: "IB" as const, city: "Dubai" },
    { slug: "igcse-private-tutor-dubai", keyword: "IGCSE private tutor in Dubai", h1: "IGCSE Private Tutor in Dubai", title: "IGCSE Private Tutor Dubai | One-to-One Tutoring", desc: "Private IGCSE tutor in Dubai for Cambridge and Edexcel students. One-to-one online.", board: "IGCSE" as const, city: "Dubai" },
    { slug: "ib-tutor-near-me-dubai", keyword: "IB tutor near me in Dubai", h1: "IB Tutor Near Me in Dubai", title: "IB Tutor Near Me Dubai | Find Local IB Tutors", desc: "Find an IB tutor near you in Dubai. Online one-to-one lessons — no location limit.", board: "IB" as const, city: "Dubai" },
    { slug: "igcse-tutor-al-ain", keyword: "IGCSE tutor in Al Ain", h1: "IGCSE Tutor in Al Ain", title: "IGCSE Tutor Al Ain | Cambridge Tutoring", desc: "IGCSE tutor in Al Ain for Cambridge students. One-to-one online lessons, free trial.", board: "IGCSE" as const, city: "Al Ain" },
  ];
  for (const t of extraHeadTerms) {
    pages.push(page(t.slug, "head-term", { primaryKeyword: t.keyword, h1: t.h1, title: t.title, metaDescription: t.desc, board: t.board, city: t.city, uniqueAngle: `Head term for ${t.city}` }));
  }

  // ---- IGCSE × LEVEL × DUBAI (Extended/Core for top 5 subjects = 10 pages) ----
  for (const s of IGCSE_SUBJECTS.slice(0, 5)) {
    pages.push(page(`igcse-${s.slug}-extended-tutor-dubai`, "subject-level", {
      board: "IGCSE", subject: `${s.name} Extended`, level: "Extended", city: "Dubai",
      primaryKeyword: `IGCSE ${s.name} Extended tutor in Dubai`,
      h1: `IGCSE ${s.name} Extended Tutor in Dubai`,
      title: `IGCSE ${s.name} Extended Tutor Dubai | Cambridge Tutoring`,
      metaDescription: `IGCSE ${s.name} Extended tutor in Dubai. One-to-one online lessons for Cambridge Extended tier.`,
      uniqueAngle: `Extended-tier specific — grade boundaries, Paper 4 (Extended), marking criteria`,
    }));
  }

  // ---- AREA × SUBJECT combos for top areas (Marina, Jumeirah, Downtown × Math, Physics, Chemistry = 9) ----
  const topAreas = DUBAI_AREAS.slice(0, 3);
  const topSubjects = IB_SUBJECTS.slice(0, 3);
  for (const a of topAreas) {
    for (const s of topSubjects) {
      pages.push(page(`ib-${s.slug}-tutor-${a.slug}`, "area", {
        board: "IB", city: "Dubai", area: a.name, subject: s.full,
        primaryKeyword: `IB ${s.name} tutor in ${a.name}`,
        h1: `IB ${s.name} Tutor in ${a.name}, Dubai`,
        title: `IB ${s.name} Tutor ${a.name} Dubai | Online Tutoring`,
        metaDescription: `IB ${s.name} tutor for families in ${a.name}, Dubai. One-to-one online lessons, free trial.`,
        uniqueAngle: `${s.name} tutoring for ${a.name} families — nearby IB schools offering ${s.name}`,
      }));
    }
  }

  // ---- EXTRA IGCSE AREAS (3 more) ----
  for (const a of DUBAI_AREAS.slice(5, 8)) {
    pages.push(page(`igcse-tutor-${a.slug}`, "area", {
      board: "IGCSE", city: "Dubai", area: a.name,
      primaryKeyword: `IGCSE tutor in ${a.name}`,
      h1: `IGCSE Tutor in ${a.name}, Dubai`,
      title: `IGCSE Tutor ${a.name} Dubai | Cambridge Tutoring`,
      metaDescription: `IGCSE tutor for families in ${a.name}, Dubai. One-to-one online lessons for Cambridge students.`,
      uniqueAngle: `IGCSE-specific for ${a.name} — nearby British-curriculum schools`,
    }));
  }

  // ---- LONG-TAIL INFORMATIONAL (20) ----
  const longTail: Array<{ slug: string; keyword: string; h1: string; title: string; desc: string; board: PageDef["board"]; angle: string }> = [
    { slug: "ib-tutor-cost-dubai", keyword: "IB tutor cost in Dubai", h1: "IB Tutor Cost in Dubai", title: "IB Tutor Cost Dubai | How Much Does IB Tutoring Cost?", desc: "IB tutor cost in Dubai: rates from AED 150-650/hr depending on subject, level and tutor experience. Full pricing guide.", board: "IB", angle: "Pricing guide — AED ranges by subject/level, what moves the price" },
    { slug: "ib-tutor-rates-dubai", keyword: "IB tutor rates in Dubai", h1: "IB Tutor Rates in Dubai", title: "IB Tutor Rates Dubai 2027 | Current Tutoring Prices", desc: "Current IB tutor rates in Dubai for 2027. Compare prices for HL, SL, MYP and IGCSE tutoring.", board: "IB", angle: "Rate comparison — tables by subject, HL vs SL, group vs 1-to-1" },
    { slug: "how-to-find-ib-tutor-dubai", keyword: "how to find an IB tutor in Dubai", h1: "How to Find an IB Tutor in Dubai", title: "How to Find an IB Tutor in Dubai | Parent's Guide", desc: "Complete guide to finding the right IB tutor in Dubai. What to look for, questions to ask, red flags to avoid.", board: "IB + IGCSE", angle: "Guide format — vetting checklist, questions, red flags, trial lesson tips" },
    { slug: "ib-exam-preparation-dubai", keyword: "IB exam preparation in Dubai", h1: "IB Exam Preparation in Dubai", title: "IB Exam Preparation Dubai | Revision & Past Papers", desc: "IB exam preparation in Dubai: revision plans, past papers, exam technique for May and November sessions.", board: "IB", angle: "Exam timeline — when to start, paper-by-paper strategy, Dubai exam centres" },
    { slug: "igcse-exam-preparation-dubai", keyword: "IGCSE exam preparation in Dubai", h1: "IGCSE Exam Preparation in Dubai", title: "IGCSE Exam Preparation Dubai | Revision Guide", desc: "IGCSE exam preparation in Dubai for Cambridge and Edexcel students. Subject-by-subject revision strategies.", board: "IGCSE", angle: "IGCSE exam prep — component weights, practical assessments, coursework" },
    { slug: "ib-revision-dubai", keyword: "IB revision in Dubai", h1: "IB Revision in Dubai", title: "IB Revision Dubai | Intensive IB Revision Sessions", desc: "IB revision sessions in Dubai — intensive one-to-one revision for Diploma exams. Past papers and exam technique.", board: "IB", angle: "Intensive revision — holiday crash courses, topic prioritisation" },
    { slug: "ib-predicted-grades-tutor-dubai", keyword: "IB predicted grades tutor in Dubai", h1: "IB Predicted Grades Tutor in Dubai", title: "IB Predicted Grades Tutor Dubai | Raise Your Predicted", desc: "Raise your IB predicted grades with a specialist tutor in Dubai. One-to-one sessions focused on grade boundaries.", board: "IB", angle: "Predicted grades strategy — when schools set them, how to influence them" },
    { slug: "ib-ia-help-dubai", keyword: "IB IA help in Dubai", h1: "IB IA Help in Dubai", title: "IB IA Help Dubai | Internal Assessment Tutoring", desc: "IB Internal Assessment help in Dubai. One-to-one guidance on IA structure, research question, and academic honesty.", board: "IB", angle: "IA-specific — academic honesty rules, what tutors can/cannot do, timeline" },
    { slug: "ib-cas-tutor-dubai", keyword: "IB CAS tutor in Dubai", h1: "IB CAS Support in Dubai", title: "IB CAS Help Dubai | Creativity, Activity, Service", desc: "IB CAS support in Dubai: guidance on reflections, evidence portfolio and CAS project. One-to-one coaching.", board: "IB", angle: "CAS-specific — project ideas for Dubai, reflection writing, portfolio" },
    { slug: "ib-ee-help-dubai", keyword: "IB Extended Essay help in Dubai", h1: "IB Extended Essay Help in Dubai", title: "IB Extended Essay Help Dubai | EE Tutoring & Guidance", desc: "IB Extended Essay help in Dubai. One-to-one guidance on research question, structure and academic writing.", board: "IB", angle: "EE-specific — subject choice, supervisor role vs tutor role, academic honesty" },
    { slug: "ib-tutor-online-uae", keyword: "IB tutor online UAE", h1: "IB Tutor Online in the UAE", title: "IB Tutor Online UAE | Live Online IB Tutoring", desc: "Find an IB tutor online in the UAE. Live one-to-one lessons for Diploma, MYP and IGCSE students across all emirates.", board: "IB", city: "UAE", angle: "Online-first pan-UAE, Studio platform, whiteboard" },
    { slug: "ib-tutor-fees-dubai", keyword: "IB tutor fees in Dubai", h1: "IB Tutor Fees in Dubai", title: "IB Tutor Fees Dubai 2027 | Complete Fee Guide", desc: "IB tutor fees in Dubai for 2027: subject-by-subject breakdown in AED. What you pay for and why rates vary.", board: "IB", angle: "Fee guide — different from 'cost' page, focus on fee structure and what's included" },
    { slug: "ib-summer-tutor-dubai", keyword: "IB summer tutor in Dubai", h1: "IB Summer Tutoring in Dubai", title: "IB Summer Tutor Dubai | Holiday IB Tutoring", desc: "IB summer tutoring in Dubai: intensive holiday sessions to prepare for Year 12 or catch up. One-to-one online.", board: "IB", angle: "Summer-specific — bridging MYP to DP, pre-DP prep, holiday scheduling" },
    { slug: "ib-crash-course-dubai", keyword: "IB crash course in Dubai", h1: "IB Crash Course in Dubai", title: "IB Crash Course Dubai | Intensive IB Revision", desc: "IB crash course in Dubai: intensive revision sessions before May and November exams. One-to-one, online.", board: "IB", angle: "Crash course — 2-4 week intensive, topic triage, exam technique drills" },
    { slug: "ib-math-tutor-cost-dubai", keyword: "IB math tutor cost in Dubai", h1: "IB Math Tutor Cost in Dubai", title: "IB Math Tutor Cost Dubai | Maths Tutoring Rates", desc: "IB math tutor cost in Dubai: AED rates for AA HL, AA SL, AI HL and AI SL. What drives the price.", board: "IB", angle: "Math-specific pricing — AA vs AI, HL premium, Paper 3" },
    { slug: "ib-physics-tutor-cost-dubai", keyword: "IB physics tutor cost in Dubai", h1: "IB Physics Tutor Cost in Dubai", title: "IB Physics Tutor Cost Dubai | Physics Tutoring Rates", desc: "IB physics tutor cost in Dubai: AED rates for HL and SL Physics. Why Physics tutors are scarcer and cost more.", board: "IB", angle: "Physics-specific pricing — scarcity, lab component, Paper 3 (HL)" },
    { slug: "ib-tutor-al-wasl-dubai", keyword: "IB tutor in Al Wasl", h1: "IB Tutor in Al Wasl, Dubai", title: "IB Tutor Al Wasl Dubai | Online IB Tutoring", desc: "IB tutor for families in Al Wasl, Dubai. One-to-one online lessons for DP, MYP and IGCSE students.", board: "IB", angle: "Al Wasl neighbourhood — nearby schools, family demographics" },
    { slug: "ib-tutor-al-safa-dubai", keyword: "IB tutor in Al Safa", h1: "IB Tutor in Al Safa, Dubai", title: "IB Tutor Al Safa Dubai | Online IB Tutoring", desc: "IB tutor for families in Al Safa, Dubai. One-to-one online lessons for Diploma and MYP students.", board: "IB", angle: "Al Safa neighbourhood — premium area, nearby IB schools" },
    { slug: "ib-tutor-al-sufouh-dubai", keyword: "IB tutor in Al Sufouh", h1: "IB Tutor in Al Sufouh, Dubai", title: "IB Tutor Al Sufouh Dubai | Online IB Tutoring", desc: "IB tutor for families in Al Sufouh, Dubai. Home to Dubai College and Wellington — specialist IB support.", board: "IB", angle: "Al Sufouh — Dubai College, Wellington, Knowledge Village proximity" },
    { slug: "ib-tutor-al-garhoud-dubai", keyword: "IB tutor in Al Garhoud", h1: "IB Tutor in Al Garhoud, Dubai", title: "IB Tutor Al Garhoud Dubai | Online IB Tutoring", desc: "IB tutor for families in Al Garhoud, Dubai. One-to-one online lessons for IB and IGCSE students.", board: "IB", angle: "Al Garhoud — central location, mixed expat community" },
  ];

  for (const t of longTail) {
    pages.push(page(t.slug, "long-tail", { primaryKeyword: t.keyword, h1: t.h1, title: t.title, metaDescription: t.desc, board: t.board, city: t.board === "IB + IGCSE" ? "Dubai" : (pages.find(p => p.slug === t.slug)?.city ?? "Dubai"), uniqueAngle: t.angle }));
  }

  return pages;
}

/* ------------------------------------------------------------------ */
/* Output                                                              */
/* ------------------------------------------------------------------ */

interface PagesMeta {
  slug: string;
  path: string;
  kind: PageDef["kind"];
  board: PageDef["board"];
  subject: string;
  level: string;
  city: string;
  area: string;
  school: string;
  primaryKeyword: string;
  h1: string;
  title: string;
  metaDescription: string;
  parentPath: string;
  uniqueAngle: string;
  lastUpdated: string;
}

function parentPath(p: PageDef): string {
  if (p.kind === "head-term") return "/";
  if (p.kind === "subject" || p.kind === "subject-level") {
    const citySlug = p.city.toLowerCase().replace(/\s+/g, "-");
    if (citySlug === "dubai") return "/ib-tutor-dubai/";
    if (citySlug === "abu-dhabi") return "/ib-tutor-abu-dhabi/";
    return "/";
  }
  if (p.kind === "area") return "/ib-tutor-dubai/";
  if (p.kind === "school") return "/ib-tutor-dubai/";
  return "/ib-tutor-dubai/";
}

function toMeta(p: PageDef): PagesMeta {
  return {
    slug: p.slug,
    path: `/${p.slug}/`,
    kind: p.kind,
    board: p.board,
    subject: p.subject,
    level: p.level,
    city: p.city,
    area: p.area,
    school: p.school,
    primaryKeyword: p.primaryKeyword,
    h1: p.h1,
    title: p.title,
    metaDescription: p.metaDescription,
    parentPath: parentPath(p),
    uniqueAngle: p.uniqueAngle,
    lastUpdated: new Date().toISOString().slice(0, 10),
  };
}

function main(): void {
  const pages = buildPages();
  const metas = pages.map(toMeta);

  // Check for duplicates
  const slugs = new Set<string>();
  for (const m of metas) {
    if (slugs.has(m.slug)) {
      console.error(`DUPLICATE SLUG: ${m.slug}`);
      process.exitCode = 1;
      return;
    }
    slugs.add(m.slug);
  }

  const mode = process.argv[2];

  if (mode === "--report") {
    const byKind = new Map<string, number>();
    for (const m of metas) byKind.set(m.kind, (byKind.get(m.kind) ?? 0) + 1);
    console.log(`Total: ${metas.length} pages`);
    for (const [kind, count] of [...byKind.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${kind}: ${count}`);
    }
    return;
  }

  if (mode === "--briefs") {
    mkdirSync(BRIEFS_DIR, { recursive: true });
    for (const m of metas) {
      writeFileSync(join(BRIEFS_DIR, `${m.slug}.json`), JSON.stringify(m, null, 1) + "\n");
    }
    console.log(`Wrote ${metas.length} briefs to ${BRIEFS_DIR}`);
    return;
  }

  // Default: write pages-data.json
  writeFileSync(OUT, JSON.stringify(metas, null, 1) + "\n");
  console.log(`Wrote ${metas.length} pages to ${OUT}`);
}

main();
