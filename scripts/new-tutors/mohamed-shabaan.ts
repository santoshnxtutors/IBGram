// Mohamed Sayed Shabaan: Senior Arabic Language Teacher, 28 years experience, $50/hr.
// No application row — created directly from CV and WhatsApp instruction.
//   npx tsx --env-file=.env scripts/new-tutors/mohamed-shabaan.ts                     # dry run
//   npx tsx --env-file=.env scripts/new-tutors/mohamed-shabaan.ts --write --password=…
import { PrismaClient, type Curriculum } from "@prisma/client";
import { hashPassword, validatePasswordPolicy } from "@ibgram/authentication";
import { storedProfileVerdict } from "../../src/lib/tutor/publish-gate";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");
const PASSWORD = process.argv.find((a) => a.startsWith("--password="))?.slice(11) ?? "";
const SOURCE = "scripts/new-tutors/mohamed-shabaan.ts";
const ISSUED = "27 Dec 2026";
const TX = { timeout: 60_000, maxWait: 20_000 };
const slugify = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const url = (slug: string) => `https://www.ibgram.com/tutor-profile/${slug}/`;

type Faq = { question: string; answer: string };
type Qual = { title: string; description: string };
type Subject = { name: string; curriculum: Curriculum; level?: string };
type Curr = { curriculum: Curriculum; programme: string | null; isPrimary?: boolean };

const SLUG = "mohamed-shabaan-arabic-tutor";
const EMAIL = "shabaanm810@gmail.com";
const PHONE = "+20 1002419386";
const NAME = "Mohamed Sayed Shabaan";

const HEADLINE = "Senior Arabic Language Tutor | Cambridge IGCSE, Pearson Edexcel, IB Arabic | 28 Years";
const BIO = "Mohamed Sayed Shabaan is a senior Arabic language tutor with 28 years of experience, teaching Cambridge IGCSE Arabic First Language, Pearson Edexcel IGCSE Arabic, IAL Arabic and IB Arabic.";
const ABOUT = [
  "Mohamed Sayed Shabaan is a senior Arabic language educator with 28 years of teaching experience (since 1998), specialising in international Arabic programmes and examination preparation. Mohamed teaches Cambridge IGCSE Arabic First Language (0508), Pearson Edexcel International GCSE Arabic (4AA1), Pearson International A Level (IAL) Arabic, and IB Arabic.",
  "Mohamed is a Cambridge Certified Trainer and Pearson Certified Trainer, and the author of 'Al-Wafi', an Arabic educational book and learning resource. Lessons cover grammar, rhetoric, reading comprehension, literature, and multiple forms of writing, with structured revision programmes and examination-focused resources.",
  "Mohamed graduated from Ain Shams University, Egypt. Fees are $50 per hour.",
];

const SUBJECTS: Subject[] = [
  { name: "Arabic", curriculum: "IGCSE", level: "IGCSE and A Level" },
  { name: "Arabic", curriculum: "IB", level: "IB Arabic" },
];

const CURRICULUMS: Curr[] = [
  { curriculum: "IGCSE", programme: null, isPrimary: true },
  { curriculum: "IB", programme: null },
];

const QUALS: Qual[] = [
  { title: "Cambridge Certified Trainer", description: "Arabic language programmes." },
  { title: "Pearson Certified Trainer", description: "Arabic language programmes." },
  { title: "Author of 'Al-Wafi'", description: "An Arabic educational book and learning resource." },
  { title: "28 Years of Arabic Language Teaching", description: "Since 1998, across Cambridge IGCSE, Pearson Edexcel, IAL and IB Arabic." },
];

const FAQS: Faq[] = [
  { question: "What do you teach?", answer: "Cambridge IGCSE Arabic First Language (0508), Pearson Edexcel International GCSE Arabic (4AA1), Pearson IAL Arabic, and IB Arabic." },
  { question: "How much experience do you have?", answer: "28 years, since 1998, with Cambridge and Pearson trainer certifications." },
  { question: "What are your fees?", answer: "$50 per hour." },
  { question: "What approach do you use?", answer: "Structured lessons in grammar, rhetoric, reading comprehension, literature and writing, with revision programmes and exam-focused resources." },
];

async function ensureCity() {
  let country = await prisma.country.findUnique({ where: { code: "EG" } });
  country ??= await prisma.country.create({ data: { name: "Egypt", code: "EG", slug: "egypt" } });
  const city = await prisma.city.findFirst({ where: { countryId: country.id, slug: "cairo" } });
  if (city) return city;
  let state = await prisma.state.findFirst({ where: { countryId: country.id, name: "Cairo" } });
  state ??= await prisma.state.create({ data: { countryId: country.id, name: "Cairo", slug: "cairo" } });
  return prisma.city.create({ data: { countryId: country.id, stateId: state.id, name: "Cairo", slug: "cairo", timezone: "Africa/Cairo" } });
}

async function uniqueUsername(email: string) {
  const base = email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 24) || "tutor";
  let username = base;
  for (let i = 2; await prisma.user.findUnique({ where: { username }, select: { id: true } }); i += 1) username = `${base}${i}`;
  return username;
}

async function writeNew(passwordHash: string) {
  const city = await ensureCity();
  const email = EMAIL.toLowerCase();
  const existingUser = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true, tutorProfile: { select: { slug: true } } } });
  if (existingUser?.tutorProfile && existingUser.tutorProfile.slug !== SLUG) throw new Error(`${email} already owns ${existingUser.tutorProfile.slug}`);
  const username = existingUser ? null : await uniqueUsername(email);

  const data = {
    displayName: NAME, email, phone: PHONE, status: "active" as const, headline: HEADLINE, bio: BIO, about: ABOUT.join("\n\n"),
    experienceYears: 28, rating: 4, hourlyRate: 50, currency: "USD", verified: true, approved: true, faqs: FAQS, deletedAt: null,
  };
  const profile = {
    education: "Ain Shams University, Egypt",
    methodology: "Structured lessons in grammar, rhetoric, reading comprehension, literature and writing, with revision programmes and examination-focused resources.",
    responseTime: "< 30 mins",
    availabilityText: "Scheduled on request",
    languages: ["English", "Arabic"],
    tags: ["Arabic tutor", "IGCSE Arabic tutor", "IB Arabic tutor", "Cambridge Arabic tutor", "Pearson Arabic tutor", "Arabic First Language tutor"],
    metadata: { teachingModes: ["online"], qualifications: QUALS, countriesCovered: ["eg"], visibilityPlacements: [] },
  };

  return prisma.$transaction(async (tx) => {
    const user = existingUser
      ? await tx.user.update({ where: { id: existingUser.id }, data: { passwordHash, status: "active", accountType: "tutor" }, select: { id: true } })
      : await tx.user.create({
          data: { email, username: username!, passwordHash, firstName: "Mohamed", lastName: "Sayed Shabaan", accountType: "tutor", status: "active" },
          select: { id: true },
        });
    const tutor = await tx.tutor.upsert({ where: { slug: SLUG }, create: { slug: SLUG, userId: user.id, ...data }, update: { userId: user.id, ...data } });
    await tx.tutorProfile.upsert({ where: { tutorId: tutor.id }, create: { tutorId: tutor.id, ...profile }, update: profile });
    await tx.tutorSubject.deleteMany({ where: { tutorId: tutor.id } });
    await tx.tutorCurriculum.deleteMany({ where: { tutorId: tutor.id } });
    await tx.tutorLocation.deleteMany({ where: { tutorId: tutor.id } });
    await tx.tutorSubject.createMany({
      data: SUBJECTS.map((s, i) => ({ tutorId: tutor.id, subjectName: s.name, subjectSlug: slugify(s.name), curriculum: s.curriculum, level: s.level ?? null, priority: i })),
    });
    await tx.tutorCurriculum.createMany({ data: CURRICULUMS.map((c) => ({ tutorId: tutor.id, curriculum: c.curriculum, programme: c.programme, isPrimary: c.isPrimary ?? false })) });
    await tx.tutorLocation.create({
      data: { tutorId: tutor.id, cityId: city.id, cityName: city.name, citySlug: city.slug,
        homeTutoringAvailable: false, onlineTutoringAvailable: true, hybridTutoringAvailable: false, isPrimary: true,
        notes: "Online sessions only." },
    });
    await tx.auditLog.create({
      data: { action: existingUser ? "tutor.login.reset" : "tutor.login.create", entityType: "User", entityId: user.id,
        metadata: { tutorId: tutor.id, email, reason: `Temp password issued with ${SOURCE} on ${ISSUED}.`, source: SOURCE } },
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
  if (BIO.length > 200) throw new Error(`bio too long: ${BIO.length}c`);
  const exists = await prisma.tutor.findUnique({ where: { slug: SLUG }, select: { id: true } });
  console.log(`${exists ? "update" : "create"} ${NAME} <${EMAIL}> ${PHONE} -> ${SLUG}`);
  if (WRITE) {
    const passwordHash = await hashPassword(PASSWORD);
    const v = await writeNew(passwordHash);
    console.log(`ok   ${url(SLUG)} | completeness ${v?.percent}% | missing: ${v?.missing.join(", ") || "nothing"}`);
    console.log(`live tutors: ${await prisma.tutor.count({ where: { deletedAt: null, status: "active", approved: true } })}`);
  }
  await prisma.$disconnect();
  if (!WRITE) return;
  const secret = process.env.REVALIDATION_SECRET?.trim();
  if (!secret) return console.log("REVALIDATION_SECRET not set.");
  const res = await fetch("https://www.ibgram.com/api/revalidate/", {
    method: "POST",
    headers: { "content-type": "application/json", "x-revalidation-secret": secret },
    body: JSON.stringify({ tags: ["cms:tutors", "cms:tutor-visibility", "seo:sitemap"], paths: ["/tutors/", `/tutor-profile/${SLUG}/`], expireNow: true, reason: SOURCE }),
  });
  console.log(`site cache refresh: ${res.status}`);
})().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await prisma.$disconnect(); process.exit(1); });
