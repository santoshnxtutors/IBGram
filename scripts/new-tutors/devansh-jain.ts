// Devansh Jain: profile from his CV, photo from the media library, and a login on his email.
// Current employer left unnamed; family details, date of birth and street address stay out.
// The password is passed in, never stored here (the repo is public).
//   npx tsx --env-file=.env scripts/new-tutors/devansh-jain.ts                      # dry run
//   npx tsx --env-file=.env scripts/new-tutors/devansh-jain.ts --write --password=…
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "@ibgram/authentication";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");
const PASSWORD = process.argv.find((a) => a.startsWith("--password="))?.slice(11) ?? "";
const SLUG = "devansh-jain-online-ib-physics-maths-tutor";
const EMAIL = "devanshjain0810@gmail.com";
const PHOTO = "/api/media/tutors/mxiqvtoq-031334fc-Devansh_Jain.jpeg"; // media library, uploaded 11 Dec 2026
const URL = `https://www.ibgram.com/tutor-profile/${SLUG}/`;
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const about = [
  "Devansh Jain is a Physics and Mathematics educator with more than 8 years of experience in teaching and academic facilitation. Devansh currently teaches Physics to IB and Cambridge (CAIE) senior secondary classes at an international school, and teaches online in English and Hindi.",
  "From 2022 to 2026 Devansh was Physics and Mathematics Facilitator for IB MYP and CBSE senior classes at Vidya Global School, Meerut, supervising the IB MYP Personal Project and serving as examination in-charge for CBSE and the IB MYP eAssessment. Devansh's students scored 7/7 in the MYP eAssessment in Mathematics and Physics and 7/7 in the Personal Project, with a 100% result in the board examination.",
  "Earlier roles include PGT Physics and Head of the Science Department at Millennium Public School, guest lecturer in Physics and Electronics at D.N. (P.G.) College and TGT Physics at Bhai Jogh Singh Public School. Devansh has also served as a CBSE board practical examiner and exam paper checker, and mentored a science project selected at the regional level of the CBSE Science Exhibition.",
  "Devansh holds an M.Sc. in Physics with a specialisation in Electronics (2020) and a B.Ed. in Physical Sciences and Mathematics (2024) from Chaudhary Charan Singh University (CCSU), and a B.Sc. in Electronics (2017) from the University of Delhi. Lessons cover IB DP Physics, IB MYP Science and Mathematics, and IGCSE Science and Mathematics. Fees are $20 per hour, and class times are arranged with each student.",
].join("\n\n");

const tutor = {
  displayName: "Devansh Jain", email: EMAIL, phone: "+91 9999376650", status: "active" as const,
  headline: "Online IB DP Physics, MYP and IGCSE Science and Maths Tutor | M.Sc. Physics, B.Ed.",
  bio: "Devansh Jain is an online IB DP Physics tutor with 8+ years of experience, also teaching IB MYP and IGCSE Science and Mathematics, with an M.Sc. in Physics and a B.Ed.",
  about, experienceYears: 8, rating: 4, hourlyRate: 20, currency: "USD", avatarUrl: PHOTO,
  verified: true, approved: true, deletedAt: null,
  faqs: [
    { question: "Which subjects do you teach?", answer: "IB DP Physics, IB MYP Science and Mathematics, and IGCSE Science and Mathematics." },
    { question: "How much experience do you have?", answer: "More than 8 years in teaching and academic facilitation, across IB MYP, IB and Cambridge senior secondary and CBSE classes." },
    { question: "What are your qualifications?", answer: "An M.Sc. in Physics and a B.Ed. from Chaudhary Charan Singh University, and a B.Sc. in Electronics from the University of Delhi." },
    { question: "Do you support the MYP Personal Project?", answer: "Yes. I have supervised the IB MYP Personal Project, and my students have scored 7/7 in it." },
    { question: "In which languages do you teach?", answer: "English and Hindi." },
    { question: "What are your fees?", answer: "$20 per hour." },
  ],
};

const profile = {
  education: "M.Sc. Physics (Electronics specialisation), Chaudhary Charan Singh University (CCSU), 2020\nB.Ed. (Physical Sciences and Mathematics), CCSU, 2024\nB.Sc. Electronics, University of Delhi, 2017",
  methodology: "One-to-one online Physics and Mathematics lessons planned around the student's syllabus and assessments, from MYP criteria and the eAssessment to IB DP and IGCSE exam papers.",
  responseTime: "< 30 mins", availabilityText: "Scheduled on request", languages: ["English", "Hindi"],
  tags: ["IB DP Physics tutor", "MYP Science tutor", "MYP Maths tutor", "IGCSE Science tutor", "IGCSE Maths tutor", "MYP Personal Project supervisor"],
  metadata: {
    teachingModes: ["online"], countriesCovered: ["in"], visibilityPlacements: [],
    qualifications: [
      { title: "M.Sc. Physics", description: "Chaudhary Charan Singh University (CCSU), 2020. Specialisation in Electronics." },
      { title: "B.Ed.", description: "CCSU, 2024. Physical Sciences and Mathematics." },
      { title: "B.Sc. Electronics", description: "University of Delhi, 2017." },
      { title: "IB MYP Personal Project Supervisor", description: "Also examination in-charge for the IB MYP eAssessment." },
      { title: "CBSE Board Practical Examiner", description: "Practical examiner, observer and exam paper checker." },
      { title: "Head of Science Department", description: "Millennium Public School, 2021–2022." },
    ],
  },
};

const subjects = [
  // His own list, sent 11 Dec. The IGCSE tier (Core / Extended) was not given, so it is left blank.
  { name: "Physics", curriculum: "IB" as const, level: "DP" as string | null },
  { name: "MYP Sciences", curriculum: "IB" as const, level: "MYP" },
  { name: "MYP Mathematics", curriculum: "IB" as const, level: "MYP" },
  { name: "Science", curriculum: "IGCSE" as const, level: null },
  { name: "Mathematics", curriculum: "IGCSE" as const, level: null },
];
const curriculums = [
  { curriculum: "IB" as const, programme: null, isPrimary: true }, { curriculum: "IB" as const, programme: "DP", isPrimary: false },
  { curriculum: "IB" as const, programme: "MYP", isPrimary: false }, { curriculum: "IGCSE" as const, programme: null, isPrimary: false },
];

(async () => {
  if (tutor.bio.length > 200) throw new Error(`bio ${tutor.bio.length}c`);
  const [asset, user, existing] = await Promise.all([
    prisma.asset.findFirst({ where: { url: PHOTO }, select: { id: true } }),
    prisma.user.findFirst({ where: { email: { equals: EMAIL, mode: "insensitive" } }, select: { id: true } }),
    prisma.tutor.findUnique({ where: { slug: SLUG }, select: { id: true } }),
  ]);
  if (!asset) throw new Error(`photo not in the media library: ${PHOTO}`);
  console.log(`${WRITE ? "WRITING" : "DRY RUN"}: ${existing ? "update" : "create"} ${SLUG} | login ${user ? "exists" : "new"} ${EMAIL} | photo ok | bio ${tutor.bio.length}c | about ${about.split(/\s+/).length}w`);
  if (!WRITE) return prisma.$disconnect();
  if (!user && PASSWORD.length < 10) throw new Error("--password= is missing or shorter than 10 characters");

  let india = await prisma.country.findUnique({ where: { code: "IN" } });
  india ??= await prisma.country.create({ data: { name: "India", code: "IN", slug: "india" } });
  let up = await prisma.state.findFirst({ where: { countryId: india.id, name: "Uttar Pradesh" } });
  up ??= await prisma.state.create({ data: { countryId: india.id, name: "Uttar Pradesh", slug: "uttar-pradesh" } });
  let city = await prisma.city.findFirst({ where: { countryId: india.id, slug: "meerut" } });
  city ??= await prisma.city.create({ data: { countryId: india.id, stateId: up.id, name: "Meerut", slug: "meerut", timezone: "Asia/Kolkata" } });

  const passwordHash = PASSWORD ? await hashPassword(PASSWORD) : null;
  await prisma.$transaction(async (tx) => {
    const login = user
      ? await tx.user.update({ where: { id: user.id }, data: { ...(passwordHash ? { passwordHash } : {}), status: "active", accountType: "tutor" }, select: { id: true } })
      : await tx.user.create({ data: { email: EMAIL, username: "devanshjain0810", passwordHash: passwordHash!, firstName: "Devansh", lastName: "Jain", accountType: "tutor", status: "active", avatarUrl: PHOTO }, select: { id: true } });
    const t = await tx.tutor.upsert({ where: { slug: SLUG }, create: { slug: SLUG, userId: login.id, ...tutor }, update: { userId: login.id, ...tutor } });
    await tx.tutorProfile.upsert({ where: { tutorId: t.id }, create: { tutorId: t.id, ...profile }, update: profile });
    await tx.tutorSubject.deleteMany({ where: { tutorId: t.id } });
    await tx.tutorCurriculum.deleteMany({ where: { tutorId: t.id } });
    await tx.tutorLocation.deleteMany({ where: { tutorId: t.id } });
    await tx.tutorAsset.deleteMany({ where: { tutorId: t.id, role: "avatar" } });
    await tx.tutorSubject.createMany({ data: subjects.map((s, i) => ({ tutorId: t.id, subjectName: s.name, subjectSlug: slugify(s.name), curriculum: s.curriculum, level: s.level, priority: i })) });
    await tx.tutorCurriculum.createMany({ data: curriculums.map((c) => ({ tutorId: t.id, ...c })) });
    await tx.tutorLocation.create({
      data: { tutorId: t.id, cityId: city.id, cityName: city.name, citySlug: city.slug, areaName: "All over Meerut", areaSlug: "all-over-meerut",
        homeTutoringAvailable: false, onlineTutoringAvailable: true, isPrimary: true, notes: "Online sessions only." },
    });
    await tx.tutorAsset.create({ data: { tutorId: t.id, assetId: asset.id, role: "avatar" } });
    // hasKnownPassword() reads this row, so the account counts as having a staff-issued password.
    if (passwordHash) await tx.auditLog.create({
      data: { action: user ? "tutor.login.reset" : "tutor.login.create", entityType: "User", entityId: login.id,
        metadata: { tutorId: t.id, email: EMAIL, reason: "Login issued with the profile, default password.", source: "scripts/new-tutors/devansh-jain.ts" } },
    });
  }, { timeout: 60_000, maxWait: 20_000 });
  console.log("done", URL);
  await prisma.$disconnect();

  // A direct write skips the console's revalidation; the tutor list is cached for 6 hours.
  const secret = process.env.REVALIDATION_SECRET?.trim();
  if (!secret) return console.log("REVALIDATION_SECRET not set: the directory stays stale for up to 6 hours.");
  const res = await fetch("https://www.ibgram.com/api/revalidate/", {
    method: "POST",
    headers: { "content-type": "application/json", "x-revalidation-secret": secret },
    body: JSON.stringify({ tags: ["cms:tutors", "cms:tutor-visibility", "seo:sitemap"], paths: ["/tutors/", `/tutor-profile/${SLUG}/`], expireNow: true, reason: "scripts/new-tutors/devansh-jain.ts" }),
  });
  console.log(`site cache refresh: ${res.status}`);
})().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await prisma.$disconnect(); process.exit(1); });
