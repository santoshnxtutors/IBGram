// Nancy Kejriwal: Biology/Zoology Lecturer, 8 years experience, ₹2,000/hr.
//   npx tsx --env-file=.env scripts/new-tutors/nancy-kejriwal.ts                     # dry run
//   npx tsx --env-file=.env scripts/new-tutors/nancy-kejriwal.ts --write --password=…
import { PrismaClient, type Curriculum } from "@prisma/client";
import { hashPassword, validatePasswordPolicy } from "@ibgram/authentication";
import { storedProfileVerdict } from "../../src/lib/tutor/publish-gate";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");
const PASSWORD = process.argv.find((a) => a.startsWith("--password="))?.slice(11) ?? "";
const SOURCE = "scripts/new-tutors/nancy-kejriwal.ts";
const ISSUED = "27 Dec 2026";
const TX = { timeout: 60_000, maxWait: 20_000 };
const slugify = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const url = (slug: string) => `https://www.ibgram.com/tutor-profile/${slug}/`;
const notes = (slug: string, email: string) => `${url(slug)}\nLogin: ${email} (temp password issued ${ISSUED})`;

const APP_ID = "cmy4pjrfe0emtqml5oxb2x60m";
const SLUG = "nancy-kejriwal-online-ib-igcse-biology-tutor";
const EMAIL = "kejriwalnancy03@gmail.com";
const PHONE = "";
const NAME = "Nancy Kejriwal";

const HEADLINE = "Online IB, IGCSE and A Level Biology Tutor | M.Sc. Biology, 8 Years";
const BIO = "Nancy Kejriwal is an online Biology tutor with an M.Sc. in Biology and 8 years of experience, teaching IB Biology, IGCSE Biology, A Level Biology and AP Biology.";
const ABOUT = [
  "Nancy Kejriwal is an online Biology educator with 8 years of teaching experience across secondary and senior-secondary levels. Nancy teaches IB Biology, Cambridge and Pearson Edexcel IGCSE Biology, A Level Biology, and AP Biology and Honors Biology, with a focus on inquiry-based learning, concept visualisation and examination preparation.",
  "Nancy holds an M.Sc. in Biology (Life Sciences) and a B.Sc. in Biology, Botany and Zoology. Nancy has trained AP Biology students across all 8 College Board units and is experienced with FRQ writing workshops, diagnostic mock exams and virtual lab investigations. Lessons use diagrams, 3D visual models and digital tools to simplify complex topics in genetics, human physiology, molecular biology, ecology and biotechnology.",
  "Classes are available mornings (5:00–9:00 AM IST) and evenings (9:00 PM–12:00 AM IST), with flexibility for other time zones. Fees are ₹2,000 per hour.",
];

const SUBJECTS: { name: string; curriculum: Curriculum; level?: string }[] = [
  { name: "Biology", curriculum: "IB", level: "IB Biology" },
  { name: "Biology", curriculum: "IGCSE", level: "IGCSE and A Level" },
];

const CURRICULUMS: { curriculum: Curriculum; programme: string | null; isPrimary?: boolean }[] = [
  { curriculum: "IB", programme: null, isPrimary: true },
  { curriculum: "IB", programme: "DP" },
  { curriculum: "IGCSE", programme: null },
];

const QUALS: { title: string; description: string }[] = [
  { title: "M.Sc. Biology (Life Sciences)", description: "Specialisation in Biology." },
  { title: "B.Sc. Biology, Botany and Zoology", description: "Undergraduate degree." },
  { title: "AP and Advanced Pedagogy Training", description: "AP Biology curriculum pacing, College Board scoring rubrics and flipped classroom methodologies." },
  { title: "8 Years of Biology Teaching", description: "Across IB, IGCSE, A Level, AP Biology and competitive exam coaching." },
];

const FAQS: { question: string; answer: string }[] = [
  { question: "What do you teach?", answer: "IB Biology, IGCSE Biology, A Level Biology, AP Biology and Honors Biology." },
  { question: "How much experience do you have?", answer: "8 years, with an M.Sc. in Biology and AP pedagogy training." },
  { question: "When are you available?", answer: "Mornings 5:00–9:00 AM IST and evenings 9:00 PM–12:00 AM IST, with flexibility for other time zones." },
  { question: "What are your fees?", answer: "₹2,000 per hour." },
];

async function ensureCity() {
  const country = await prisma.country.findUnique({ where: { code: "IN" } });
  if (!country) throw new Error("India not found");
  let city = await prisma.city.findFirst({ where: { countryId: country.id, slug: "online-india" } });
  if (!city) {
    let state = await prisma.state.findFirst({ where: { countryId: country.id, name: "India" } });
    state ??= await prisma.state.create({ data: { countryId: country.id, name: "India", slug: "india" } });
    city = await prisma.city.create({ data: { countryId: country.id, stateId: state.id, name: "India (Online)", slug: "online-india", timezone: "Asia/Kolkata" } });
  }
  return city;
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
    displayName: NAME, email, phone: PHONE || null, status: "active" as const, headline: HEADLINE, bio: BIO, about: ABOUT.join("\n\n"),
    experienceYears: 8, rating: 4, hourlyRate: 2000, currency: "INR", verified: true, approved: true, faqs: FAQS, deletedAt: null,
  };
  const profile = {
    education: "M.Sc. Biology (Life Sciences); B.Sc. Biology, Botany and Zoology",
    methodology: "Inquiry-based learning with concept visualisation, diagrams, 3D models, virtual labs, diagnostic mocks and FRQ workshops.",
    responseTime: "< 30 mins",
    availabilityText: "Mornings 5:00–9:00 AM IST, evenings 9:00 PM–12:00 AM IST",
    languages: ["English", "Hindi"],
    tags: ["Biology tutor", "IB Biology tutor", "IGCSE Biology tutor", "A Level Biology tutor", "AP Biology tutor", "Online Biology tutor"],
    metadata: { teachingModes: ["online"], qualifications: QUALS, countriesCovered: ["in"], visibilityPlacements: [] },
  };

  return prisma.$transaction(async (tx) => {
    const user = existingUser
      ? await tx.user.update({ where: { id: existingUser.id }, data: { passwordHash, status: "active", accountType: "tutor" }, select: { id: true } })
      : await tx.user.create({
          data: { email, username: username!, passwordHash, firstName: "Nancy", lastName: "Kejriwal", accountType: "tutor", status: "active" },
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
    await tx.jobApplication.update({ where: { id: APP_ID }, data: { status: "shortlisted", adminNotes: notes(SLUG, email) } });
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
  const app = await prisma.jobApplication.findUnique({ where: { id: APP_ID }, select: { email: true } });
  if (app?.email.toLowerCase() !== EMAIL) throw new Error(`application ${APP_ID} does not match ${EMAIL}`);
  const exists = await prisma.tutor.findUnique({ where: { slug: SLUG }, select: { id: true } });
  console.log(`${exists ? "update" : "create"} ${NAME} <${EMAIL}> -> ${SLUG}`);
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
