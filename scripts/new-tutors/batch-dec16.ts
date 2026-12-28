// 16 December: one tutor application (Dr Babusha Mittal) becomes a live profile with a
// login, verified, rating 4. Written from the application form only.
// The password is never in this file (the repo is public): pass it with --password=.
//   npx tsx --env-file=.env scripts/new-tutors/batch-dec16.ts                       # dry run
//   npx tsx --env-file=.env scripts/new-tutors/batch-dec16.ts --write --password=…
import { PrismaClient, type Curriculum } from "@prisma/client";
import { hashPassword, validatePasswordPolicy } from "@ibgram/authentication";
import { storedProfileVerdict } from "../../src/lib/tutor/publish-gate";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");
const PASSWORD = process.argv.find((a) => a.startsWith("--password="))?.slice(11) ?? "";
const SOURCE = "scripts/new-tutors/batch-dec16.ts";
const ISSUED = "16 Dec 2026";
const REASON = "Temp password issued with the 16 December tutor batch.";
const TX = { timeout: 60_000, maxWait: 20_000 };
const slugify = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const url = (slug: string) => `https://www.ibgram.com/tutor-profile/${slug}/`;
const notes = (slug: string, email: string) => `${url(slug)}\nLogin: ${email} (temp password issued ${ISSUED})`;

type Faq = { question: string; answer: string };
type Qual = { title: string; description: string };
type Subject = { name: string; curriculum: Curriculum; level?: string };
type Curr = { curriculum: Curriculum; programme: string | null; isPrimary?: boolean };
type Place = { country: [string, string]; state: string; city: string; tz: string; area: string };
type Mode = "online" | "home" | "hybrid";
type Seed = {
  app: string; slug: string; name: string; email: string; phone: string;
  headline: string; bio: string; about: string[];
  exp: number | null; rate: number | null; currency: "INR" | "USD";
  education: string; methodology: string; availability: string; languages: string[]; tags: string[];
  quals: Qual[]; countries: string[]; subjects: Subject[]; curriculums: Curr[]; place: Place; modes: Mode[]; faqs: Faq[];
};

const NEW: Seed[] = [
  {
    app: "cmxopwhaj0091qmfl2soc2x5q",
    slug: "dr-babusha-mittal-online-igcse-a-level-chemistry-tutor",
    name: "Dr Babusha Mittal", email: "babushachm@gmail.com", phone: "+91 8868985535",
    headline: "Online IGCSE and A Level Chemistry Tutor | PhD, 15 Years",
    bio: "Dr Babusha Mittal is an online Chemistry and Science tutor with a PhD and 15 years of experience, teaching Cambridge IGCSE, AS and A Level Chemistry, and CBSE and ICSE Science.",
    about: [
      "Dr Babusha Mittal is an online Chemistry and Science tutor based in Jaipur, Rajasthan, with 15 years of experience. Dr Mittal teaches Cambridge IGCSE Chemistry and Science, AS and A Level Chemistry, and Science and Chemistry for CBSE and ICSE students.",
      "Dr Mittal holds a PhD in Chemistry and Environmental Science from Poornima University, Jaipur. Lessons are one-to-one and online, planned around the student's syllabus and upcoming assessments.",
      "Classes are available Monday to Saturday after 5 PM, and fees are ₹1,500 to ₹2,000 per hour.",
    ],
    // The form ticks IGCSE, A Level and CBSE / ICSE only, so no IB here.
    exp: 15, rate: 1500, currency: "INR",
    education: "PhD in Chemistry and Environmental Science, Poornima University, Jaipur",
    methodology: "One-to-one online lessons planned around the student's syllabus and upcoming assessments.",
    availability: "Monday to Saturday, after 5 PM",
    languages: ["English"],
    tags: ["IGCSE Chemistry tutor", "A Level Chemistry tutor", "AS Level Chemistry tutor", "IGCSE Science tutor", "Online Chemistry tutor", "Chemistry tutor Jaipur"],
    quals: [
      { title: "PhD in Chemistry and Environmental Science", description: "Poornima University, Jaipur." },
      { title: "15 Years of Experience", description: "Cambridge IGCSE, AS and A Level, CBSE and ICSE." },
    ],
    countries: ["in"],
    subjects: [{ name: "Chemistry", curriculum: "IGCSE", level: "IGCSE and A Level" }, { name: "Science", curriculum: "IGCSE", level: "IGCSE" }],
    curriculums: [{ curriculum: "IGCSE", programme: null, isPrimary: true }],
    place: { country: ["India", "IN"], state: "Rajasthan", city: "Jaipur", tz: "Asia/Kolkata", area: "All over Jaipur" },
    modes: ["online"],
    faqs: [
      { question: "What do you teach?", answer: "Cambridge IGCSE Chemistry and Science, AS and A Level Chemistry, and Science and Chemistry for CBSE and ICSE." },
      { question: "How much experience do you have?", answer: "15 years." },
      { question: "What are your qualifications?", answer: "A PhD in Chemistry and Environmental Science from Poornima University, Jaipur." },
      { question: "When are you available?", answer: "Monday to Saturday after 5 PM, online." },
      { question: "What are your fees?", answer: "₹1,500 to ₹2,000 per hour." },
    ],
  },
];

async function ensureCity(p: Place) {
  const [cName, code] = p.country;
  let country = await prisma.country.findUnique({ where: { code } });
  country ??= await prisma.country.create({ data: { name: cName, code, slug: slugify(cName) } });
  const city = await prisma.city.findFirst({ where: { countryId: country.id, slug: slugify(p.city) } });
  if (city) return city;
  let state = await prisma.state.findFirst({ where: { countryId: country.id, name: p.state } });
  state ??= await prisma.state.create({ data: { countryId: country.id, name: p.state, slug: slugify(p.state) } });
  return prisma.city.create({ data: { countryId: country.id, stateId: state.id, name: p.city, slug: slugify(p.city), timezone: p.tz } });
}

/** The same loop as admin/api/tutors/[id]/login. */
async function uniqueUsername(email: string) {
  const base = email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 24) || "tutor";
  let username = base;
  for (let i = 2; await prisma.user.findUnique({ where: { username }, select: { id: true } }); i += 1) username = `${base}${i}`;
  return username;
}

async function writeNew(t: Seed, passwordHash: string) {
  const city = await ensureCity(t.place);
  const email = t.email.toLowerCase();
  const existingUser = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true, tutorProfile: { select: { slug: true } } } });
  // An account under this email that owns a DIFFERENT profile is somebody's own signup: stop, don't steal it.
  if (existingUser?.tutorProfile && existingUser.tutorProfile.slug !== t.slug) throw new Error(`${email} already owns ${existingUser.tutorProfile.slug}`);
  const username = existingUser ? null : await uniqueUsername(email);
  const [firstName, ...rest] = t.name.replace(/^Dr\.?\s+/i, "").split(/\s+/);
  const home = t.modes.includes("home");

  const data = {
    displayName: t.name, email, phone: t.phone, status: "active" as const, headline: t.headline, bio: t.bio, about: t.about.join("\n\n"),
    experienceYears: t.exp, rating: 4, hourlyRate: t.rate, currency: t.currency, verified: true, approved: true, faqs: t.faqs, deletedAt: null,
  };
  const profile = {
    education: t.education, methodology: t.methodology, responseTime: "< 30 mins", availabilityText: t.availability,
    languages: t.languages, tags: t.tags,
    metadata: { teachingModes: t.modes, qualifications: t.quals, countriesCovered: t.countries, visibilityPlacements: [] },
  };

  return prisma.$transaction(async (tx) => {
    const user = existingUser
      ? await tx.user.update({ where: { id: existingUser.id }, data: { passwordHash, status: "active", accountType: "tutor" }, select: { id: true } })
      : await tx.user.create({
          data: { email, username: username!, passwordHash, firstName: firstName || t.name, lastName: rest.join(" ") || null, accountType: "tutor", status: "active" },
          select: { id: true },
        });
    const tutor = await tx.tutor.upsert({ where: { slug: t.slug }, create: { slug: t.slug, userId: user.id, ...data }, update: { userId: user.id, ...data } });
    await tx.tutorProfile.upsert({ where: { tutorId: tutor.id }, create: { tutorId: tutor.id, ...profile }, update: profile });
    await tx.tutorSubject.deleteMany({ where: { tutorId: tutor.id } });
    await tx.tutorCurriculum.deleteMany({ where: { tutorId: tutor.id } });
    await tx.tutorLocation.deleteMany({ where: { tutorId: tutor.id } });
    await tx.tutorSubject.createMany({
      data: t.subjects.map((s, i) => ({ tutorId: tutor.id, subjectName: s.name, subjectSlug: slugify(s.name), curriculum: s.curriculum, level: s.level ?? null, priority: i })),
    });
    await tx.tutorCurriculum.createMany({ data: t.curriculums.map((c) => ({ tutorId: tutor.id, curriculum: c.curriculum, programme: c.programme, isPrimary: c.isPrimary ?? false })) });
    await tx.tutorLocation.create({
      data: { tutorId: tutor.id, cityId: city.id, cityName: city.name, citySlug: city.slug, areaName: t.place.area, areaSlug: slugify(t.place.area),
        homeTutoringAvailable: home, onlineTutoringAvailable: true, hybridTutoringAvailable: t.modes.includes("hybrid"), isPrimary: true,
        notes: home ? `Online sessions, and home visits in ${city.name}.` : "Online sessions only." },
    });
    await tx.jobApplication.update({ where: { id: t.app }, data: { status: "shortlisted", adminNotes: notes(t.slug, email) } });
    await tx.auditLog.create({
      data: { action: existingUser ? "tutor.login.reset" : "tutor.login.create", entityType: "User", entityId: user.id,
        metadata: { tutorId: tutor.id, email, reason: REASON, source: SOURCE } },
    });
    return storedProfileVerdict(tx, tutor.id);
  }, TX);
}

(async () => {
  console.log(WRITE ? "WRITING" : "DRY RUN");
  if (WRITE) {
    const policy = validatePasswordPolicy(PASSWORD);
    if (!policy.valid) throw new Error(`--password= is missing or fails the password policy: ${policy.errors.join(" ")}`);
  }
  for (const t of NEW) {
    if (t.bio.length > 200) throw new Error(`${t.slug}: bio ${t.bio.length}c`);
    const app = await prisma.jobApplication.findUnique({ where: { id: t.app }, select: { email: true } });
    if (app?.email.toLowerCase() !== t.email) throw new Error(`${t.slug}: application ${t.app} does not match ${t.email}`);
    const exists = await prisma.tutor.findUnique({ where: { slug: t.slug }, select: { id: true } });
    console.log(`${exists ? "update" : "create"} ${t.name} <${t.email}> ${t.phone} -> ${t.slug}`);
  }
  if (WRITE) {
    const passwordHash = await hashPassword(PASSWORD);
    for (const t of NEW) {
      const v = await writeNew(t, passwordHash);
      console.log(`ok   ${url(t.slug)} | completeness ${v?.percent}% | missing: ${v?.missing.join(", ") || "nothing"}`);
    }
    console.log(`live tutors: ${await prisma.tutor.count({ where: { deletedAt: null, status: "active", approved: true } })}`);
  }
  await prisma.$disconnect();
  if (!WRITE) return;

  // A direct write skips the console's revalidation, and the site holds the tutor list for 6 hours.
  const secret = process.env.REVALIDATION_SECRET?.trim();
  if (!secret) return console.log("REVALIDATION_SECRET not set: /tutors/ stays stale for up to 6 hours.");
  const res = await fetch("https://www.ibgram.com/api/revalidate/", {
    method: "POST",
    headers: { "content-type": "application/json", "x-revalidation-secret": secret },
    body: JSON.stringify({ tags: ["cms:tutors", "cms:tutor-visibility", "seo:sitemap"], paths: ["/tutors/", ...NEW.map((t) => `/tutor-profile/${t.slug}/`)], expireNow: true, reason: SOURCE }),
  });
  console.log(`site cache refresh: ${res.status}`);
})().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await prisma.$disconnect(); process.exit(1); });
