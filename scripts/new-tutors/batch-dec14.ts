// 14 December batch.
//   - NEW: 2 tutor applications (Xin Li, Vijender Kumar) become live profiles with a login.
//   - TIDY: 8 profiles the tutors made themselves. 2 were drafts (published here), 5 were live but
//     unverified, and HYND ABDELILAH is ONE tutor with one profile: her six role applications are
//     linked to that profile, never turned into profiles of their own.
//     What a tutor wrote stays. Blanks are filled, broken text is fixed, names get proper casing.
//   - Everybody ends verified with rating 4 (a rating that comes from real reviews is left alone).
//   - A temp password goes to new accounts and to Google sign-ups (they have no password of their
//     own). A tutor who chose a password at sign-up keeps it.
// The password is never in this file (the repo is public): pass it with --password=.
//   npx tsx --env-file=.env scripts/new-tutors/batch-dec14.ts                       # dry run
//   npx tsx --env-file=.env scripts/new-tutors/batch-dec14.ts --write --password=…
import { mkdirSync, writeFileSync } from "node:fs";
import { PrismaClient, type Curriculum } from "@prisma/client";
import { hashPassword, validatePasswordPolicy } from "@ibgram/authentication";
import { storedProfileVerdict } from "../../src/lib/tutor/publish-gate";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");
const PASSWORD = process.argv.find((a) => a.startsWith("--password="))?.slice(11) ?? "";
const SOURCE = "scripts/new-tutors/batch-dec14.ts";
const ISSUED = "14 Dec 2026";
const REASON = "Temp password issued with the 14 December tutor batch.";
const TX = { timeout: 60_000, maxWait: 20_000 };
const slugify = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const url = (slug: string) => `https://www.ibgram.com/tutor-profile/${slug}/`;
const notes = (slug: string, email: string) => `${url(slug)}\nLogin: ${email} (temp password issued ${ISSUED})`;
const blank = <T,>(now: T | null | undefined, next: T) =>
  now == null || (typeof now === "string" && !now.trim()) || (Array.isArray(now) && !now.length) ? next : now;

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
    app: "cmxjy1gp702peqmea2ro2pc3f",
    slug: "xin-li-online-ib-igcse-chinese-tutor",
    name: "Xin Li", email: "lotusplumule@qq.com", phone: "+86 18526540445",
    headline: "Online IB and IGCSE Chinese Tutor | PYP, MYP, DP and A Level",
    bio: "Xin Li is a Chinese tutor with 6 years of experience, teaching Chinese across IB PYP, MYP and DP, Cambridge and Edexcel IGCSE, and A Level, online and in person in Tianjin.",
    about: [
      "Xin Li is a Chinese tutor based in Tianjin, China, with 6 years of teaching experience. Xin teaches Chinese across the IB Primary Years, Middle Years and Diploma Programmes, Cambridge and Pearson Edexcel IGCSE, and A Level.",
      "Lessons are one-to-one and planned around the student's programme, school syllabus and upcoming assessments, with work on reading, writing, listening and speaking in Chinese. Xin also supports CBSE and ICSE students who are learning Chinese.",
      "Xin holds a bachelor's degree. Classes are available online, and as home visits or hybrid lessons in Tianjin, at times arranged with each student.",
    ],
    // No fee on the form: the profile shows no price until one is set.
    exp: 6, rate: null, currency: "USD",
    education: "Bachelor's degree",
    methodology: "One-to-one Chinese lessons planned around the student's programme and school syllabus, covering reading, writing, listening and speaking.",
    availability: "Scheduled on request",
    languages: ["Chinese", "English"],
    tags: ["IB Chinese tutor", "IB DP Chinese tutor", "MYP Chinese tutor", "IGCSE Chinese tutor", "A Level Chinese tutor", "Chinese tutor Tianjin"],
    quals: [
      { title: "Bachelor's Degree", description: "Undergraduate degree." },
      { title: "6 Years Teaching Chinese", description: "IB PYP, MYP and DP, Cambridge and Pearson Edexcel IGCSE, and A Level." },
    ],
    countries: ["cn"],
    subjects: [{ name: "Chinese", curriculum: "IB", level: "PYP, MYP and DP" }, { name: "Chinese", curriculum: "IGCSE", level: "IGCSE and A Level" }],
    curriculums: [
      { curriculum: "IB", programme: null, isPrimary: true }, { curriculum: "IB", programme: "DP" }, { curriculum: "IB", programme: "MYP" },
      { curriculum: "IB", programme: "PYP" }, { curriculum: "IGCSE", programme: null },
    ],
    place: { country: ["China", "CN"], state: "Tianjin", city: "Tianjin", tz: "Asia/Shanghai", area: "All over Tianjin" },
    modes: ["online", "home", "hybrid"],
    faqs: [
      { question: "Which courses do you teach?", answer: "Chinese across IB PYP, MYP and DP, Cambridge and Pearson Edexcel IGCSE, and A Level. I also support CBSE and ICSE students." },
      { question: "How much experience do you have?", answer: "6 years of teaching Chinese." },
      { question: "Are lessons online or in person?", answer: "Both. I teach online, and offer home visits and hybrid lessons in Tianjin." },
      { question: "When are you available?", answer: "Class times are arranged with each student." },
    ],
  },
  {
    app: "cmxia947e03aqqm2qm3ry0s2v",
    slug: "vijender-kumar-online-ib-igcse-a-level-maths-tutor",
    name: "Vijender Kumar", email: "vijender001@gmail.com", phone: "+91 8816861234",
    headline: "Online IB DP Maths AA HL/SL, IGCSE and A Level Maths Tutor | M.Tech, IIT Kharagpur",
    bio: "Vijender Kumar is an online Maths tutor with 12 years of experience and an M.Tech from IIT Kharagpur, teaching IB DP Maths AA HL and SL, IGCSE, A Level and CBSE Class 11–12 Maths.",
    about: [
      "Vijender Kumar is an online Mathematics tutor based in Karnal, Haryana, with 12 years of teaching experience. Vijender teaches IB DP Mathematics: Analysis and Approaches at HL and SL, Cambridge and Pearson Edexcel IGCSE Mathematics, A Level Mathematics, and CBSE Mathematics for Classes 11 and 12.",
      "Vijender holds an M.Tech in Computer Science from IIT Kharagpur. Lessons are one-to-one and online, planned around the student's syllabus, exam board and upcoming assessments.",
      "Classes run on weekdays, 4:00–8:00 AM and 4:00–9:00 PM IST, and fees range from ₹1,000 to ₹1,500 per hour.",
    ],
    exp: 12, rate: 1000, currency: "INR",
    education: "M.Tech Computer Science, IIT Kharagpur",
    methodology: "One-to-one online Mathematics lessons planned around the student's syllabus, exam board and upcoming assessments.",
    availability: "Weekdays, 4:00–8:00 AM and 4:00–9:00 PM IST",
    languages: ["English", "Hindi"],
    tags: ["IB Maths AA tutor", "IB Maths AA HL tutor", "IGCSE Maths tutor", "A Level Maths tutor", "CBSE Class 11–12 Maths tutor", "Online Maths tutor"],
    quals: [
      { title: "M.Tech Computer Science", description: "IIT Kharagpur." },
      { title: "12 Years of Teaching Experience", description: "IB DP Maths AA HL/SL, IGCSE, A Level and CBSE Class 11–12 Mathematics." },
    ],
    countries: ["in"],
    subjects: [{ name: "Math AA", curriculum: "IB", level: "HL and SL" }, { name: "Mathematics", curriculum: "IGCSE", level: "IGCSE and A Level" }],
    curriculums: [{ curriculum: "IB", programme: null, isPrimary: true }, { curriculum: "IB", programme: "DP" }, { curriculum: "IGCSE", programme: null }],
    place: { country: ["India", "IN"], state: "Haryana", city: "Karnal", tz: "Asia/Kolkata", area: "All over Karnal" },
    modes: ["online"],
    faqs: [
      { question: "Which courses do you teach?", answer: "IB DP Mathematics: Analysis and Approaches HL and SL, Cambridge and Edexcel IGCSE Mathematics, A Level Mathematics, and CBSE Mathematics for Classes 11 and 12." },
      { question: "How much experience do you have?", answer: "12 years of teaching experience." },
      { question: "What are your qualifications?", answer: "An M.Tech in Computer Science from IIT Kharagpur." },
      { question: "When are you available?", answer: "On weekdays, 4:00–8:00 AM and 4:00–9:00 PM IST, online." },
      { question: "What are your fees?", answer: "₹1,000 to ₹1,500 per hour." },
    ],
  },
];

// Profiles the tutors made themselves. A field that is absent here is left exactly as they wrote it.
type Tidy = {
  slug: string; name?: string; headline?: string; bio?: string;
  about?: string | ((now: string) => string);
  /** Only used where the tutor left the field empty. */
  fill?: { education?: string; methodology?: string; availabilityText?: string; tags?: string[]; countries?: string[] };
  quals: Qual[]; addFaqs: Faq[];
  levels?: Record<string, string>; // "<subject name>|<curriculum>" -> level, only where the level is empty
  area: string; cityName?: string; move?: Place;
  rateGbp?: number; // the site prices in INR or USD only
  publish?: boolean; // a draft that goes live
  password: boolean; // true = signed up with Google, gets the temp password
  apps?: string[]; // applications from the same person: adminNotes only, status untouched
};

const TIDY: Tidy[] = [
  {
    slug: "shameem-banu", name: "Shameem Banu", publish: true, password: true,
    headline: "Online IB PYP Tutor for Science, Maths and English | Certified PYP Facilitator",
    bio: "Shameem Banu is a certified IB PYP educator and academic coordinator with 8 years of experience, teaching PYP Science, Mathematics and English through inquiry-based, personalised lessons.",
    quals: [
      { title: "Bachelor of Education (B.Ed.)", description: "Parasakthi College of Education, 2022–2024." },
      { title: "Master of Computer Applications (MCA)", description: "Velammal Engineering College, Chennai, 2006–2009." },
      { title: "B.Sc. Physics", description: "Lady Doak College, Madurai, 2003–2006." },
      { title: "Professional Certificate in Teaching and Learning (PgCTL)", description: "UK Level 6 and UAE Level 7." },
      { title: "IB PYP Category 1 Workshop", description: "Making the PYP Happen: Implementing Agency." },
      { title: "Phonics Teacher Training", description: "Phonics teacher training course." },
    ],
    addFaqs: [
      { question: "What do you teach?", answer: "All IB PYP subjects, with a focus on Science and STEAM, Mathematics, English and phonics." },
      { question: "What are your qualifications?", answer: "A B.Ed., an MCA and a B.Sc. in Physics, a Professional Certificate in Teaching and Learning (PgCTL), and IB PYP Category 1 training." },
      { question: "When are you available?", answer: "Monday to Saturday, 7:00 PM to 11:00 PM IST, and any time on Sunday." },
    ],
    levels: { "PYP All Subjects|IB": "PYP", "PYP Mathematics|IB": "PYP", "PYP Language|IB": "PYP", "PYP Units of Inquiry|IB": "PYP" },
    // Her profile said Chennai with the area "SS colony"; SS Colony is in Madurai, and her application
    // (a day later) gives Madurai with a Madurai postal code.
    area: "SS Colony", move: { country: ["India", "IN"], state: "Tamil Nadu", city: "Madurai", tz: "Asia/Kolkata", area: "SS Colony" },
    apps: ["cmxm06o9l0bp2qm8t33k3hqc1"],
  },
  {
    slug: "stephen-ogbonna", name: "Stephen Ogbonna", publish: true, password: true, rateGbp: 25,
    headline: "Online IGCSE Physics Tutor | 12 Years of Experience",
    bio: "Stephen Ogbonna is an online IGCSE Physics tutor with 12 years of experience across British and American curricula, tailoring each lesson to the student's learning style.",
    about: [
      "Stephen Ogbonna is an online Physics tutor based in Abuja, Nigeria, with 12 years of teaching experience across British, American and related curricula. Stephen teaches IGCSE Physics in one-to-one online lessons.",
      "Stephen has worked with students of very different abilities and tailors each lesson to the way the student learns, aiming to build curiosity and interest in Physics alongside exam results.",
      "Classes are available Monday to Sunday, 7 AM to 10 PM, and fees are £25 per hour.",
    ].join("\n\n"),
    fill: {
      methodology: "One-to-one online Physics lessons tailored to each student's learning style, building curiosity and interest in the subject.",
      tags: ["IGCSE Physics tutor", "Online Physics tutor", "British curriculum Physics tutor", "American curriculum Physics tutor", "Physics tutor Abuja"],
      countries: ["ng"],
    },
    quals: [{ title: "12 Years of Teaching Experience", description: "Physics across British, American and related curricula." }],
    addFaqs: [
      { question: "What do you teach?", answer: "IGCSE Physics, in one-to-one online lessons." },
      { question: "How much experience do you have?", answer: "12 years, across British, American and related curricula." },
      { question: "When are you available?", answer: "Monday to Sunday, 7 AM to 10 PM." },
      { question: "What are your fees?", answer: "£25 per hour." },
    ],
    levels: { "Physics|IGCSE": "Core and Extended" },
    area: "All over Abuja",
  },
  {
    slug: "mohammad-taha", password: true,
    headline: "Online IGCSE, O Level and A Level Mathematics Tutor | Cambridge and Edexcel",
    // His was a 49-character fragment.
    bio: "Mohammad Taha is an online Mathematics and Additional Mathematics tutor preparing students for Cambridge and Edexcel O Level, IGCSE and A Level exams.",
    about: (now) => now.replace("A and A grades*", "A* and A grades"), // the asterisk had been eaten as formatting
    fill: { availabilityText: "Scheduled on request" },
    quals: [
      { title: "BSc Mechanical Engineering", description: "Bachelor's degree in Mechanical Engineering." },
      { title: "Cambridge and Edexcel Mathematics", description: "O Level, IGCSE and A Level Mathematics and Additional Mathematics." },
    ],
    addFaqs: [
      { question: "Which courses do you teach?", answer: "Mathematics and Additional Mathematics for Cambridge and Edexcel O Level, IGCSE and A Level." },
      { question: "How are lessons structured?", answer: "Concepts first, then targeted past-paper questions, mark-scheme breakdowns and time-management practice for the student's exam board." },
      { question: "In which languages do you teach?", answer: "English, Hindi and Urdu." },
    ],
    area: "All over Karachi",
  },
  {
    slug: "shreya-c", password: false, // chose a password at sign-up and uses it
    quals: [
      { title: "B.A. in English Literature", description: "Bachelor's degree in English Literature." },
      { title: "TESOL Certification", description: "Certified to teach English to speakers of other languages." },
      { title: "Specialization in Creative Writing", description: "Creative writing specialisation." },
      { title: "10+ Years of Teaching Experience", description: "IB, IGCSE, Cambridge, Pearson Edexcel and Indian boards." },
    ],
    addFaqs: [],
    area: "All over Kolkata",
  },
  {
    slug: "priya-krishnan", password: false, // chose a password at sign-up
    headline: "Online IB PYP and Early Years Tutor | PYP Exhibition Mentor",
    // Hers was cut off mid-sentence at the field limit.
    bio: "Priya Krishnan is an online IB PYP and Early Years tutor who has taught in Chennai and Goa, offering inquiry-based learning support and PYP Exhibition mentoring for primary students.",
    about: (now) => now.replace(/^PRIYA KRISHNAN\n[^\n]+\n\nProfessional Biography\n/, ""), // pasted CV letterhead
    fill: { tags: ["IB PYP tutor", "PYP Exhibition mentor", "Early Years tutor", "Inquiry-based learning", "Inclusive education"] },
    quals: [
      { title: "M.A. English Literature", description: "Master's degree in English Literature." },
      { title: "B.Ed.", description: "English specialisation." },
      { title: "PYP Exhibition Mentor", description: "Grade 5 PYP Exhibition mentoring for four consecutive years." },
      { title: "HRD-Certified Bharatanatyam Tutor", description: "12 years of teaching Indian classical dance." },
    ],
    addFaqs: [
      { question: "What do you teach?", answer: "IB PYP and Early Years learning support, PYP Units of Inquiry, primary English and literacy, and Grade 5 PYP Exhibition mentoring." },
      { question: "Do you work with children who need extra learning support?", answer: "Yes. I have classroom experience with children with diverse learning needs, including autism and language-processing difficulties, and I use differentiated, individual support." },
      { question: "When are you available?", answer: "Monday to Saturday, online." },
    ],
    area: "All over Chennai",
  },
  {
    slug: "jayesh-chaudhari", password: true,
    headline: "IB and IGCSE Maths, Physics and Chemistry Tutor in Navi Mumbai | 14+ Years",
    fill: { education: "Mechanical Engineering", countries: ["in"] },
    quals: [
      { title: "Mechanical Engineer", description: "Engineering background applied to teaching Physics and Mathematics." },
      { title: "14+ Years of One-to-One Tutoring", description: "Grade 8–12 Mathematics, Physics and Chemistry across IGCSE, IB MYP and DP, ICSE/ISC and CBSE, since 2012." },
    ],
    addFaqs: [
      { question: "Which subjects and boards do you teach?", answer: "Mathematics, Physics and Chemistry for Grades 8–12 across Cambridge IGCSE, IB MYP and DP, ICSE/ISC and CBSE." },
      { question: "Do you offer home tuition?", answer: "Yes. In-person one-to-one home tuition across Kharghar, New Panvel, CBD Belapur, Seawoods, Nerul and Vashi, as well as live online and hybrid sessions." },
      { question: "How do you track progress?", answer: "With chapter worksheets, regular timed tests with written evaluations, and progress updates for parents." },
    ],
    area: "All over Navi Mumbai",
  },
  {
    slug: "daniele-buglino", name: "Daniele Buglino", password: true, cityName: "Lao Cai",
    headline: "Online IB MYP and DP English Language and Literature Tutor | M.Ed., 28 Years",
    quals: [
      { title: "M.Ed. in English Education", description: "Literature and Writing Skills, University of Southampton, 2001." },
      { title: "International Professional Certificate in School Leadership", description: "University College London (UCL), 2020." },
      { title: "TESOL Diploma", description: "ITTI London, 1998." },
      { title: "B.Ed.", description: "Hereford University, 1994–1997." },
      { title: "IB MYP and DP Training", description: "English Language and Literature training and certification." },
    ],
    addFaqs: [
      { question: "Which courses do you teach?", answer: "IB MYP and DP English Language and Literature, English A: Literature and English B, as well as Cambridge IGCSE and A Level English." },
      { question: "What are your qualifications?", answer: "An M.Ed. in English Education from the University of Southampton, a B.Ed., a TESOL Diploma, and a school leadership certificate from University College London." },
      { question: "When are you available?", answer: "Monday to Thursday, 5 PM to 9 PM South East Asia time, online." },
    ],
    area: "All over Lao Cai",
  },
  {
    // One tutor, one profile: she was already live, so nothing new is created. Her six role
    // applications (IB, IB DP, IGCSE, online, UAE, worldwide) carry the same line as her headline;
    // what they add is the reach, which goes into the FAQs. Each application is linked to the profile.
    slug: "hynd-abdelilah", name: "Hynd Abdelilah", password: false, cityName: "Antalya", // chose a password at sign-up
    headline: "Online IB, IGCSE, GCSE and A Level French Tutor | DAEFLE, 15+ Years",
    // Her own text with the typing slips fixed; nothing added.
    about: [
      "I speak 8 languages: Arabic, French, English, Turkish, German, Spanish, Italian and Russian.",
      "I hold a DAEFLE diploma (Diplôme d'Aptitude à l'Enseignement du Français Langue Étrangère), which I completed with distinction. I also hold a Bachelor's degree in Science, with university studies in Biology and Geology, and a diploma in Tourism.",
      "With more than 15 years of French teaching experience, I am passionate about providing high-quality education and helping students reach their academic potential. I specialise in online one-to-one and small-group French tutoring: IGCSE, IB, KS2, KS3, KS4, GCSE, A Level, Junior and Senior Certificate, National 4 and National 5, French ab initio, FLE and adult learners.",
      "I focus on creating a positive, engaging and goal-oriented learning environment. Motivation grows when students feel successful, see progress and understand the purpose behind what they are learning.",
    ].join("\n\n"),
    quals: [
      { title: "DAEFLE", description: "Diplôme d'Aptitude à l'Enseignement du Français Langue Étrangère, Institut de Langues Étrangères (I.L.E.), with distinction." },
      { title: "Bachelor's Degree in Science", description: "University studies in Biology and Geology." },
      { title: "Diploma in Tourism", description: "Tourism Management, EFET." },
      { title: "15+ Years Teaching French", description: "IB, IGCSE, GCSE, A Level, KS2–KS4, Junior and Senior Certificate, National 4 and 5, FLE and adult learners." },
    ],
    addFaqs: [
      { question: "Which French courses do you teach?", answer: "IB DP and MYP French B, IB DP French ab initio, IGCSE, GCSE and A Level French, KS2 to KS4, Junior and Senior Certificate, National 4 and National 5, and FLE for adults." },
      { question: "Where are your students based?", answer: "Lessons are online, so students join from anywhere in the world, including the UAE." },
      { question: "What are your qualifications?", answer: "A DAEFLE diploma for teaching French as a foreign language, a Bachelor's degree in Science and a diploma in Tourism, with more than 15 years of French teaching experience." },
      { question: "Do you teach one-to-one or in groups?", answer: "Both: online one-to-one lessons and small groups." },
      { question: "Which languages do you speak?", answer: "Arabic, French, English, Turkish, German, Spanish, Italian and Russian." },
    ],
    area: "All over Antalya",
    apps: ["cmxkazel5029rqm8tkb09oq26", "cmxkb0q41029xqm8thytt86nk", "cmxkb1pn0029zqm8twqvygmm1", "cmxkb3div02a1qm8tstnfl0y9", "cmxkb3ucl02a3qm8tttaogg6e", "cmxkb4m1202a5qm8t9y38i7px"],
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
  const [firstName, ...rest] = t.name.split(/\s+/);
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

const loadTidy = (slug: string) =>
  prisma.tutor.findUnique({
    where: { slug },
    include: { profile: true, subjects: true, curriculums: true, locations: true, owner: { select: { id: true, email: true, accountType: true, passwordHash: true } }, _count: { select: { reviews: true } } },
  });

async function writeTidy(f: Tidy, passwordHash: string, usdPerGbp: number) {
  const t = await loadTidy(f.slug);
  if (!t?.owner || t.owner.accountType !== "tutor" || !t.profile) throw new Error(`${f.slug}: expected a profile with a linked tutor login`);
  const owner = t.owner;
  const p = t.profile;
  const loc = t.locations.find((l) => l.isPrimary) ?? t.locations[0];
  if (!loc) throw new Error(`${f.slug}: no location`);
  const moved = f.move ? await ensureCity(f.move) : null;

  const have = (Array.isArray(t.faqs) ? t.faqs : []) as Faq[];
  const faqs = [...have, ...f.addFaqs.filter((q) => !have.some((h) => h.question === q.question))];
  const about = typeof f.about === "function" ? f.about(t.about ?? "") : f.about;
  const meta = (p.metadata ?? {}) as Record<string, unknown>;

  return prisma.$transaction(async (tx) => {
    await tx.tutor.update({
      where: { id: t.id },
      data: {
        ...(f.name && { displayName: f.name }), ...(f.headline && { headline: f.headline }), ...(f.bio && { bio: f.bio }), ...(about && { about }),
        ...(f.rateGbp && { hourlyRate: Math.round(f.rateGbp * usdPerGbp), currency: "USD" }),
        ...(f.publish && { status: "active" as const, approved: true }),
        faqs, verified: true, rating: t._count.reviews ? t.rating : 4,
      },
    });
    await tx.tutorProfile.update({
      where: { id: p.id },
      data: {
        education: blank(p.education, f.fill?.education ?? null), methodology: blank(p.methodology, f.fill?.methodology ?? null),
        responseTime: blank(p.responseTime, "< 30 mins"), availabilityText: blank(p.availabilityText, f.fill?.availabilityText ?? null),
        tags: blank(p.tags, f.fill?.tags ?? []),
        metadata: {
          ...meta, qualifications: f.quals,
          countriesCovered: blank(meta.countriesCovered as string[] | undefined, f.fill?.countries ?? []),
          visibilityPlacements: meta.visibilityPlacements ?? [],
        } as object,
      },
    });
    for (const s of t.subjects) {
      const level = f.levels?.[`${s.subjectName}|${s.curriculum}`];
      if (level && !s.level) await tx.tutorSubject.update({ where: { id: s.id }, data: { level } });
    }
    if (moved) {
      await tx.tutorLocation.update({
        where: { id: loc.id },
        data: { cityId: moved.id, cityName: moved.name, citySlug: moved.slug, areaName: f.area, areaSlug: slugify(f.area), isPrimary: true },
      });
    } else {
      await tx.tutorLocation.update({
        where: { id: loc.id },
        data: { ...(f.cityName && { cityName: f.cityName }), areaName: loc.areaName || f.area, areaSlug: loc.areaSlug || slugify(f.area), isPrimary: true },
      });
      // The city row was typed by the tutor at sign-up ("ANTALYA", "lao cai"); the slug does not change.
      if (f.cityName) {
        const city = await tx.city.update({ where: { id: loc.cityId }, data: { name: f.cityName }, select: { stateId: true, state: { select: { name: true } } } });
        if (city.state.name.toLowerCase() === f.cityName.toLowerCase()) await tx.state.update({ where: { id: city.stateId }, data: { name: f.cityName } });
      }
    }
    if (f.name) {
      const [first, ...rest] = f.name.split(/\s+/);
      await tx.user.update({ where: { id: owner.id }, data: { firstName: first, lastName: rest.join(" ") || null } });
    }
    if (f.password) {
      await tx.user.update({ where: { id: owner.id }, data: { passwordHash } });
      // hasKnownPassword() reads this row: without it a Google-made account still counts as "no password".
      await tx.auditLog.create({ data: { action: "tutor.login.reset", entityType: "User", entityId: owner.id, metadata: { tutorId: t.id, reason: REASON, source: SOURCE } } });
    }
    const note = f.password
      ? notes(f.slug, owner.email)
      : `One live profile for every application from this tutor: ${url(f.slug)}\nLogin: ${owner.email} (own password, unchanged)`;
    for (const id of f.apps ?? []) await tx.jobApplication.update({ where: { id }, data: { adminNotes: note } });
    return storedProfileVerdict(tx, t.id);
  }, TX);
}

(async () => {
  console.log(WRITE ? "WRITING" : "DRY RUN");
  if (WRITE) {
    const policy = validatePasswordPolicy(PASSWORD);
    if (!policy.valid) throw new Error(`--password= is missing or fails the password policy: ${policy.errors.join(" ")}`);
  }
  const long = [...NEW, ...TIDY].filter((t) => (t.bio?.length ?? 0) > 200).map((t) => `${t.slug}: bio ${t.bio!.length}c`);
  if (long.length) throw new Error(long.join("; "));

  // The site stores one INR rate per currency per day.
  const fx = async (currency: string) => Number((await prisma.fxRate.findFirst({ where: { currency }, orderBy: { asOf: "desc" } }))?.rate ?? NaN);
  const usdPerGbp = (await fx("GBP")) / (await fx("USD"));
  if (!(usdPerGbp > 1 && usdPerGbp < 2)) throw new Error(`GBP to USD rate looks wrong: ${usdPerGbp}`);

  const appIds = [...NEW.map((t) => t.app), ...TIDY.flatMap((t) => t.apps ?? [])];
  const apps = await prisma.jobApplication.findMany({ where: { id: { in: appIds } }, select: { id: true, email: true, status: true, adminNotes: true } });
  for (const t of NEW) {
    const app = apps.find((a) => a.id === t.app);
    if (!app || app.email.toLowerCase() !== t.email) throw new Error(`${t.slug}: application ${t.app} does not match ${t.email}`);
    const exists = await prisma.tutor.findUnique({ where: { slug: t.slug }, select: { id: true } });
    console.log(`new  ${exists ? "update" : "create"} ${t.name} <${t.email}> ${t.phone} -> ${t.slug} (bio ${t.bio.length}c, ${t.about.join(" ").split(/\s+/).length}w)`);
  }
  for (const f of TIDY) {
    const t = await loadTidy(f.slug);
    if (!t?.owner) throw new Error(`${f.slug}: not found or no login`);
    for (const id of f.apps ?? []) {
      if (apps.find((a) => a.id === id)?.email.toLowerCase() !== t.owner.email.toLowerCase()) throw new Error(`${f.slug}: application ${id} belongs to somebody else`);
    }
    // Never write over a password the tutor chose.
    const events = (await prisma.auditLog.findMany({ where: { entityId: t.owner.id }, select: { action: true }, distinct: ["action"] })).map((e) => e.action);
    const chose = events.some((a) => a === "register.success" || /password\.(reset|change)/.test(a));
    if (f.password && chose) throw new Error(`${f.slug}: has a password of their own (${events.join(", ")})`);
    const about = typeof f.about === "function" ? f.about(t.about ?? "") : f.about;
    console.log(
      `tidy ${f.slug} [${t.status}${f.publish ? " -> active" : ""}] ${t.displayName}${f.name ? ` -> ${f.name}` : ""} <${t.email}> ${t.phone}` +
      ` | headline ${f.headline ? "set" : "kept"} | bio ${f.bio ? `set ${f.bio.length}c` : `kept ${t.bio?.length ?? 0}c`}` +
      ` | about ${about == null ? "kept" : about === t.about ? "UNCHANGED (pattern missed)" : `${t.about?.length ?? 0}c -> ${about.length}c`}` +
      ` | +${f.addFaqs.length} FAQs, ${f.quals.length} quals | ${f.move ? `city -> ${f.move.city}` : f.cityName ?? "city kept"}` +
      `${f.rateGbp ? ` | £${f.rateGbp} -> $${Math.round(f.rateGbp * usdPerGbp)} (at ${usdPerGbp.toFixed(4)})` : ""}` +
      ` | password ${f.password ? "temp" : "own, kept"} | rating ${t._count.reviews ? `${t.rating} kept` : "4"}${f.apps ? ` | ${f.apps.length} application note(s)` : ""}`,
    );
  }

  // Anybody else still unverified (a sign-up since the scan). A soft-deleted row is not a tutor any more.
  const others = await prisma.tutor.findMany({
    where: { verified: false, deletedAt: null, slug: { notIn: TIDY.map((t) => t.slug) } },
    select: { id: true, slug: true, displayName: true, status: true, rating: true, _count: { select: { reviews: true } } },
  });
  console.log(`other unverified tutors: ${others.map((t) => `${t.displayName} [${t.status}]`).join(", ") || "none"}`);
  const stillReceived = await prisma.jobApplication.findMany({ where: { status: "received", id: { notIn: appIds } }, select: { firstName: true, lastName: true, email: true } });
  console.log(`other applications still "received": ${stillReceived.map((a) => `${a.firstName} ${a.lastName} <${a.email}>`).join(", ") || "none"}`);

  if (!WRITE) return prisma.$disconnect();

  // Enough to put every changed row back by hand. tmp/ is git-ignored.
  const cityIds = (await prisma.tutorLocation.findMany({ where: { tutor: { slug: { in: TIDY.map((t) => t.slug) } } }, select: { cityId: true } })).map((l) => l.cityId);
  mkdirSync("tmp", { recursive: true });
  writeFileSync("tmp/new-tutors-dec14-backup.json", JSON.stringify({
    at: new Date().toISOString(), apps, others,
    tidied: await Promise.all(TIDY.map((t) => loadTidy(t.slug))),
    cities: await prisma.city.findMany({ where: { id: { in: cityIds } }, include: { state: true } }),
  }, null, 1));

  const passwordHash = await hashPassword(PASSWORD);
  const live: string[] = [];
  const report = (slug: string, v: Awaited<ReturnType<typeof storedProfileVerdict>>) => {
    live.push(`/tutor-profile/${slug}/`);
    console.log(`ok   ${url(slug)} | completeness ${v?.percent}% | missing: ${v?.missing.join(", ") || "nothing"}`);
  };
  for (const t of NEW) report(t.slug, await writeNew(t, passwordHash));
  for (const f of TIDY) report(f.slug, await writeTidy(f, passwordHash, usdPerGbp));
  const four = await prisma.tutor.updateMany({ where: { id: { in: others.filter((t) => !t._count.reviews).map((t) => t.id) } }, data: { verified: true, rating: 4 } });
  const kept = await prisma.tutor.updateMany({ where: { id: { in: others.filter((t) => t._count.reviews).map((t) => t.id) } }, data: { verified: true } });
  console.log(`other tutors verified: ${four.count + kept.count}`);
  console.log(`still unverified: ${await prisma.tutor.count({ where: { verified: false, deletedAt: null } })}`);
  console.log(`live tutors: ${await prisma.tutor.count({ where: { deletedAt: null, status: "active", approved: true } })}`);
  await prisma.$disconnect();

  // A direct write skips the console's revalidation, and the site holds the tutor list for 6 hours.
  const secret = process.env.REVALIDATION_SECRET?.trim();
  if (!secret) return console.log("REVALIDATION_SECRET not set: /tutors/ stays stale for up to 6 hours.");
  const res = await fetch("https://www.ibgram.com/api/revalidate/", {
    method: "POST",
    headers: { "content-type": "application/json", "x-revalidation-secret": secret },
    body: JSON.stringify({ tags: ["cms:tutors", "cms:tutor-visibility", "seo:sitemap"], paths: ["/tutors/", ...live], expireNow: true, reason: SOURCE }),
  });
  console.log(`site cache refresh: ${res.status}`);
})().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await prisma.$disconnect(); process.exit(1); });
