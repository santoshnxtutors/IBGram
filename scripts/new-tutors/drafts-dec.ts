// The two self-signup drafts (Shaheer Hashmi, Ishan Mandal): fix what was broken or blank, then publish.
// Only what the tutor wrote on the form is used; unknowns (Ishan's degree, his subject levels) stay blank.
//   npx tsx --env-file=.env scripts/new-tutors/drafts-dec.ts          # dry run
//   npx tsx --env-file=.env scripts/new-tutors/drafts-dec.ts --write
import { mkdirSync, writeFileSync } from "node:fs";
import { PrismaClient, type Curriculum } from "@prisma/client";
import { storedProfileVerdict } from "../../src/lib/tutor/publish-gate";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

type Fix = {
  slug: string; newSlug?: string; headline: string; bio: string; about: string;
  profile: { education?: string; methodology?: string; responseTime?: string; availabilityText?: string; tags?: string[] };
  quals: { title: string; description: string }[]; faqs: { question: string; answer: string }[];
  levels: Record<string, string>; // "<subject name>|<curriculum>" -> level
  addSubjects: { name: string; curriculum: Curriculum }[];
  city: { slug: string; area: string };
};

const FIXES: Fix[] = [
  {
    slug: "shaheer-hashmi",
    headline: "Online IB MYP and DP Chemistry and Integrated Sciences Tutor",
    // His own text. The stored copy was cut off mid-word ("Whether yo"), and it named two rival tutoring companies.
    bio: "Hi, I'm Shaheer! I hold a Master's in Environmental Engineering, a Bachelor's in Chemical Engineering, and a Postgraduate Certificate in Education. I teach and tutor IB MYP and DP Chemistry, Integrated Sciences, IGCSE/A-Level Chemistry, and Mathematics, with experience at international schools including Beaconhouse Newlands and Headstart School, as well as online tutoring platforms. Having completed IB CAT-2 and CAT-3 workshops, I know how to break down challenging concepts through inquiry-based learning, hands-on examples, and clear exam strategies.",
    about: "Hi, I'm Shaheer! I hold a Postgraduate Certificate in Education alongside a Master's in Environmental Engineering and a Bachelor's in Chemical Engineering. As an MYP Coordinator and former IB MYP/DP Science Lead and Chemistry teacher at Beaconhouse Newlands and Headstart School, I also tutor on online platforms and independently. I teach IB MYP and DP Chemistry, Integrated Sciences, IGCSE and A-Level Chemistry, and Mathematics. Backed by IB CAT-2 and CAT-3 training, I use inquiry-based learning, real-world connections, and tailored differentiation to turn complex topics into clear steps. From Internal Assessments, Community/Personal Projects, and lab work to IB, Cambridge, AQA, and Edexcel exams, I help students build deep understanding and strong exam confidence.",
    profile: {
      education: "Postgraduate Certificate in Education, Learning Resource Network UK (Ofqual regulated), 2024–2026\nMaster's in Environmental Engineering, National University of Sciences & Technology (NUST), Islamabad, 2021–2025\nBachelor's in Chemical Engineering, National University of Sciences & Technology (NUST), Islamabad, 2013–2017",
      availabilityText: "Weekdays 5 PM–10 PM, weekends 10 AM–10 PM",
    },
    quals: [
      { title: "Postgraduate Certificate in Education", description: "Learning Resource Network UK (Ofqual regulated), 2024–2026." },
      { title: "Master's in Environmental Engineering", description: "National University of Sciences & Technology (NUST), Islamabad, 2021–2025." },
      { title: "Bachelor's in Chemical Engineering", description: "National University of Sciences & Technology (NUST), Islamabad, 2013–2017." },
      { title: "IB Workshops", description: "Category 2 and Category 3 training." },
      { title: "MYP Coordinator", description: "Former IB MYP/DP Science Lead and Chemistry teacher." },
    ],
    faqs: [
      { question: "Which subjects do you teach?", answer: "IB MYP and DP Chemistry, MYP Integrated Sciences, IGCSE and A Level Chemistry, and Mathematics." },
      { question: "What are your qualifications?", answer: "A Postgraduate Certificate in Education, a Master's in Environmental Engineering and a Bachelor's in Chemical Engineering from NUST, Islamabad, plus IB Category 2 and Category 3 workshops." },
      { question: "Do you help with Internal Assessments and MYP projects?", answer: "Yes. I support Internal Assessments, Community and Personal Projects and lab work." },
      { question: "When are you available?", answer: "Weekdays from 5 PM to 10 PM and weekends from 10 AM to 10 PM, online." },
      { question: "What are your fees?", answer: "$50 per hour." },
    ],
    levels: { "Chemistry|IB": "MYP and DP", "MYP Sciences|IB": "MYP", "MYP Personal Project|IB": "MYP", "Chemistry|IGCSE": "IGCSE and A Level", "Combined Science|IGCSE": "IGCSE" },
    addSubjects: [],
    city: { slug: "islamabad", area: "All over Islamabad" },
  },
  {
    // Never public under "ishan", so this is the one moment the URL can change for free.
    slug: "ishan", newSlug: "ishan-mandal",
    headline: "Online IB and IGCSE Physics and Mathematics Tutor",
    bio: "Ishan Mandal is a Physics and Mathematics tutor based in Bangalore with 4 years of teaching experience, teaching IB and IGCSE Physics and Mathematics online and in hybrid lessons.",
    about: [
      "Ishan Mandal is a Physics and Mathematics teacher based in Bangalore with 4 years of teaching experience. Ishan teaches IB and IGCSE Physics and Mathematics.",
      "Lessons are one-to-one, either fully online or in a hybrid format, and are taught in English or Hindi. Each lesson is planned around the student's syllabus and school schedule.",
      "Fees are ₹1,000 per hour, and class times are arranged with each student.",
    ].join("\n\n"),
    profile: {
      methodology: "One-to-one Physics and Mathematics lessons, online or hybrid, planned around the student's syllabus and school schedule.",
      responseTime: "< 30 mins", availabilityText: "Scheduled on request",
      tags: ["IB Physics tutor", "IGCSE Physics tutor", "IB Maths tutor", "IGCSE Maths tutor", "Physics tutor Bangalore"],
    },
    quals: [{ title: "4 Years of Teaching Experience", description: "IB and IGCSE Physics and Mathematics." }],
    faqs: [
      { question: "Which subjects do you teach?", answer: "IB and IGCSE Physics and Mathematics." },
      { question: "How much experience do you have?", answer: "4 years of teaching experience." },
      { question: "Are lessons online?", answer: "Yes. Lessons are online or hybrid, in English or Hindi." },
      { question: "What are your fees?", answer: "₹1,000 per hour." },
    ],
    levels: {},
    addSubjects: [{ name: "Mathematics", curriculum: "IB" }, { name: "Mathematics", curriculum: "IGCSE" }],
    // He typed "Bengalaru", which made a new misspelled city; the real row is "Bangalore".
    city: { slug: "bangalore", area: "All over Bangalore" },
  },
];

(async () => {
  console.log(WRITE ? "WRITING" : "DRY RUN");
  const backup: unknown[] = [];
  const live: string[] = [];
  for (const f of FIXES) {
    const t = await prisma.tutor.findFirst({ where: { slug: { in: [f.slug, f.newSlug ?? f.slug] } }, include: { profile: true, subjects: true, locations: true } });
    if (!t) throw new Error(`missing ${f.slug}`);
    const city = await prisma.city.findFirst({ where: { slug: f.city.slug } });
    if (!city) throw new Error(`no city ${f.city.slug}`);
    backup.push(t);
    const slug = f.newSlug ?? f.slug;
    const meta = (t.profile?.metadata ?? {}) as Record<string, unknown>;
    console.log(`${t.displayName}: ${t.status} -> active | slug ${t.slug} -> ${slug} | city ${t.locations[0]?.cityName} -> ${city.name} | bio ${t.bio?.length ?? 0}c -> ${f.bio.length}c`);
    if (!WRITE) continue;

    const verdict = await prisma.$transaction(async (tx) => {
      await tx.tutor.update({ where: { id: t.id }, data: { slug, headline: f.headline, bio: f.bio, about: f.about, faqs: f.faqs, status: "active", approved: true } });
      await tx.tutorProfile.update({
        where: { tutorId: t.id },
        data: { ...f.profile, metadata: { ...meta, signupCity: city.name, qualifications: f.quals, visibilityPlacements: meta.visibilityPlacements ?? [] } as object },
      });
      for (const s of t.subjects) {
        const level = f.levels[`${s.subjectName}|${s.curriculum}`];
        if (level && !s.level) await tx.tutorSubject.update({ where: { id: s.id }, data: { level } });
      }
      if (f.addSubjects.length) {
        await tx.tutorSubject.createMany({ skipDuplicates: true, data: f.addSubjects.map((s, i) => ({ tutorId: t.id, subjectName: s.name, subjectSlug: slugify(s.name), curriculum: s.curriculum, priority: 10 + i })) });
      }
      await tx.tutorLocation.update({
        where: { id: t.locations[0]!.id },
        data: { cityId: city.id, cityName: city.name, citySlug: city.slug, areaName: f.city.area, areaSlug: slugify(f.city.area), isPrimary: true },
      });
      // The console's own Publish rule, reported rather than enforced: the owner asked for both to go live.
      return storedProfileVerdict(tx, t.id);
    }, { timeout: 60_000, maxWait: 20_000 });
    console.log(`  live: https://www.ibgram.com/tutor-profile/${slug}/ | completeness ${verdict?.percent}% | missing: ${verdict?.missing.join(", ") || "nothing"}`);
    live.push(`/tutor-profile/${slug}/`);
  }
  await prisma.$disconnect();
  if (!WRITE) return;

  mkdirSync("tmp", { recursive: true });
  writeFileSync("tmp/drafts-dec-backup.json", JSON.stringify(backup, null, 1));

  // A direct write skips the console's revalidation; the tutor list is cached for 6 hours.
  const secret = process.env.REVALIDATION_SECRET?.trim();
  if (!secret) return console.log("REVALIDATION_SECRET not set: the directory stays stale for up to 6 hours.");
  const res = await fetch("https://www.ibgram.com/api/revalidate/", {
    method: "POST",
    headers: { "content-type": "application/json", "x-revalidation-secret": secret },
    body: JSON.stringify({ tags: ["cms:tutors", "cms:tutor-visibility", "seo:sitemap"], paths: ["/tutors/", ...live], expireNow: true, reason: "scripts/new-tutors/drafts-dec.ts" }),
  });
  console.log(`site cache refresh: ${res.status}`);
})().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await prisma.$disconnect(); process.exit(1); });
