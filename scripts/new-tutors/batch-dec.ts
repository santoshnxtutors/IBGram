// December batch: the 8 "received" tutor applications become live profiles with logins.
//   - 6 new Tutor rows + User logins, written from the application form.
//   - 2 applicants (Sunny Bajaj, Anindya Tiwari) had already signed up with Google: their own
//     profile is kept and filled in, and the login gets the default password as well.
//   - Every application is shortlisted with the profile URL and login email in adminNotes.
//   - Every tutor still unverified is marked verified with rating 4 (a rating that comes from
//     real reviews is left alone).
// The password is never in this file (the repo is public): pass it with --password=.
//   npx tsx --env-file=.env scripts/new-tutors/batch-dec.ts                       # dry run
//   npx tsx --env-file=.env scripts/new-tutors/batch-dec.ts --write --password=…
import { mkdirSync, writeFileSync } from "node:fs";
import { PrismaClient, type Curriculum } from "@prisma/client";
import { hashPassword, validatePasswordPolicy } from "@ibgram/authentication";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");
const PASSWORD = process.argv.find((a) => a.startsWith("--password="))?.slice(11) ?? "";
const SOURCE = "scripts/new-tutors/batch-dec.ts";
const ISSUED = "10 Dec 2026";
const TX = { timeout: 60_000, maxWait: 20_000 };
const slugify = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const url = (slug: string) => `https://www.ibgram.com/tutor-profile/${slug}/`;
const notes = (slug: string, email: string) => `${url(slug)}\nLogin: ${email} (default password issued ${ISSUED})`;

type Faq = { question: string; answer: string };
type Qual = { title: string; description: string };
type Subject = { name: string; curriculum: Curriculum; level?: string };
type Curr = { curriculum: Curriculum; programme: string | null; isPrimary?: boolean };
type Place = { country: [string, string]; state: string; city: string; tz: string; area: string };
type Seed = {
  app: string; slug: string; name: string; email: string; phone: string;
  headline: string; bio: string; about: string[];
  exp: number | null; rate: number | null; currency: "INR" | "USD";
  education: string; methodology: string; availability: string; languages: string[]; tags: string[];
  quals: Qual[]; countries: string[]; subjects: Subject[]; curriculums: Curr[]; place: Place; faqs: Faq[];
};

const NEW: Seed[] = [
  {
    app: "cmxb9nyzo00cfqm06sokytftx",
    slug: "ishita-malapaka-online-ib-economics-business-management-tutor",
    name: "Ishita Malapaka", email: "malapakaishita@gmail.com", phone: "+61 417773168",
    headline: "Online IB DP Economics, Business Management and English A Tutor",
    bio: "Ishita Malapaka is an online IB DP tutor for Economics HL, Business Management HL and English A: Language and Literature SL, and an IB Diploma graduate with 2 years of tutoring experience.",
    about: [
      "Ishita Malapaka is an IB Diploma graduate based in Sydney, Australia, who tutors IB DP students online. Ishita teaches IB DP Economics HL, IB DP Business Management HL and IB DP English A: Language and Literature SL, and has 2 years of tutoring experience.",
      "Ishita completed the IB Diploma at Greenwood High International School, so the syllabus, the internal assessments and the exam papers are familiar from a student's side as well as a tutor's. Lessons are one-to-one and online, planned around the student's school syllabus and upcoming assessments.",
      "Classes are available every day between 6 AM and 10 PM, and fees are AUD 75 per hour.",
    ],
    // 75 AUD as written on the form; the site prices in INR or USD only, so the stored rate is the USD equivalent.
    exp: 2, rate: 50, currency: "USD",
    education: "IB Diploma, Greenwood High International School",
    methodology: "One-to-one online IB DP lessons planned around the student's school syllabus, internal assessments and exam papers.",
    availability: "Every day, 6:00 AM–10:00 PM",
    languages: ["English"],
    tags: ["IB Economics HL tutor", "IB Business Management HL tutor", "IB English A Language and Literature tutor", "Online IB DP tutor", "IB tutor Sydney"],
    quals: [
      { title: "IB Diploma", description: "Greenwood High International School." },
      { title: "2 Years of IB DP Tutoring", description: "Economics HL, Business Management HL and English A: Language and Literature SL." },
    ],
    countries: ["au"],
    subjects: [
      { name: "Economics", curriculum: "IB", level: "HL" },
      { name: "Business Management", curriculum: "IB", level: "HL" },
      { name: "English A: Language and Literature", curriculum: "IB", level: "SL" },
    ],
    curriculums: [{ curriculum: "IB", programme: null, isPrimary: true }, { curriculum: "IB", programme: "DP" }],
    place: { country: ["Australia", "AU"], state: "New South Wales", city: "Sydney", tz: "Australia/Sydney", area: "All over Sydney" },
    faqs: [
      { question: "Which subjects do you teach?", answer: "IB DP Economics HL, IB DP Business Management HL and IB DP English A: Language and Literature SL." },
      { question: "What is your background?", answer: "I completed the IB Diploma at Greenwood High International School and have been tutoring IB DP students for 2 years." },
      { question: "When are you available?", answer: "Every day between 6 AM and 10 PM, online." },
      { question: "What are your fees?", answer: "AUD 75 per hour." },
    ],
  },
  {
    app: "cmx986x1n00c5qm06zpf1ko94",
    slug: "shweta-dhawan-online-ib-igcse-hindi-tutor",
    name: "Shweta Dhawan", email: "shwetaraj33@gmail.com", phone: "+91 9884089834",
    headline: "Online IB DP, MYP and IGCSE Hindi Tutor | 14 Years of Experience",
    bio: "Shweta Dhawan is an online Hindi tutor with 14 years of experience, teaching Hindi from Grade 6 to IB DP Year 2 across IB MYP, IB DP and Cambridge IGCSE.",
    about: [
      "Shweta Dhawan is an online Hindi tutor based in Kolkata, West Bengal, with 14 years of teaching experience. Shweta teaches Hindi from Grade 6 through IB DP Year 2, covering IB MYP, IB DP and Cambridge IGCSE Hindi.",
      "Shweta works as an independent Hindi educator with students from Grade 6 to IB DP 1 and 2. Lessons are one-to-one and online, and build reading, writing, grammar and speaking for the student's own course and assessment tasks.",
      "Shweta holds a B.Com from Kumaun University, Nainital. Classes run Monday to Friday, 10:00–11:00 AM and 12:30–2:00 PM IST, and fees are ₹1,200 per hour.",
    ],
    exp: 14, rate: 1200, currency: "INR",
    education: "B.Com, Kumaun University, Nainital",
    methodology: "One-to-one online Hindi lessons for Grade 6 to IB DP Year 2: reading, writing, grammar and speaking matched to the student's course and assessment tasks.",
    availability: "Monday to Friday, 10:00–11:00 AM and 12:30–2:00 PM IST",
    languages: ["Hindi", "English"],
    tags: ["IB Hindi tutor", "IB DP Hindi tutor", "MYP Hindi tutor", "IGCSE Hindi tutor", "Online Hindi tutor"],
    quals: [
      { title: "14 Years Teaching Hindi", description: "Grade 6 to IB DP Year 2, across IB MYP, IB DP and Cambridge IGCSE." },
      { title: "B.Com", description: "Kumaun University, Nainital." },
    ],
    countries: ["in"],
    subjects: [{ name: "Hindi", curriculum: "IB", level: "MYP and DP" }, { name: "Hindi", curriculum: "IGCSE" }],
    curriculums: [{ curriculum: "IB", programme: null, isPrimary: true }, { curriculum: "IB", programme: "DP" }, { curriculum: "IB", programme: "MYP" }, { curriculum: "IGCSE", programme: null }],
    place: { country: ["India", "IN"], state: "West Bengal", city: "Kolkata", tz: "Asia/Kolkata", area: "All over Kolkata" },
    faqs: [
      { question: "Which classes do you teach?", answer: "Hindi from Grade 6 to IB DP Year 2, including IB MYP, IB DP and Cambridge IGCSE Hindi." },
      { question: "How much experience do you have?", answer: "14 years of teaching Hindi." },
      { question: "When are you available?", answer: "Monday to Friday, 10:00–11:00 AM and 12:30–2:00 PM IST, online." },
      { question: "What are your fees?", answer: "₹1,200 per hour." },
    ],
  },
  {
    app: "cmx7nkpj600c0qm06o34fmn2g",
    slug: "ayesha-khalid-online-ib-pyp-tutor",
    name: "Ayesha Khalid", email: "akhalidak12@gmail.com", phone: "+92 3330774224",
    headline: "Online IB PYP Tutor for All Subjects | MS Media Studies",
    bio: "Ayesha Khalid is an online IB PYP tutor with 5 years of experience, teaching all PYP subjects and supporting media work such as portfolios and graphics, with an MS in Media Studies.",
    about: [
      "Ayesha Khalid is an online IB PYP tutor based in Islamabad, Pakistan, with 5 years of experience. Ayesha teaches all PYP subjects to primary-years students in one-to-one online lessons.",
      "Ayesha holds an MS in Media Studies from Bahria University and has managed social media accounts for several schools. Alongside PYP tutoring, Ayesha helps students with media work such as portfolios, graphics and social media posts.",
      "Classes are online on weekdays, at times arranged with each family.",
    ],
    // "2000" on the form with no currency named; stored as written. Confirm INR vs PKR with the tutor.
    exp: 5, rate: 2000, currency: "INR",
    education: "MS Media Studies, Bahria University",
    methodology: "One-to-one online lessons across all IB PYP subjects, with extra support for media work such as portfolios and graphics.",
    availability: "Weekdays, arranged with each family",
    languages: ["English"],
    tags: ["IB PYP tutor", "PYP all subjects tutor", "Online primary tutor", "Student portfolio support", "IB tutor Islamabad"],
    quals: [
      { title: "MS Media Studies", description: "Bahria University." },
      { title: "5 Years of Experience", description: "All IB PYP subjects." },
      { title: "School Social Media Management", description: "Has managed social media accounts for several schools." },
    ],
    countries: ["pk"],
    subjects: [{ name: "PYP All Subjects", curriculum: "IB" }],
    curriculums: [{ curriculum: "IB", programme: null, isPrimary: true }, { curriculum: "IB", programme: "PYP" }],
    place: { country: ["Pakistan", "PK"], state: "Islamabad", city: "Islamabad", tz: "Asia/Karachi", area: "All over Islamabad" },
    faqs: [
      { question: "What do you teach?", answer: "All IB PYP subjects, in one-to-one online lessons." },
      { question: "Can you help with media and portfolio work?", answer: "Yes. I hold an MS in Media Studies and help with portfolios, graphics and social media posts." },
      { question: "How much experience do you have?", answer: "5 years." },
      { question: "When are you available?", answer: "On weekdays, at times arranged with each family." },
    ],
  },
  {
    app: "cmx78zczd00b0qm06mjsim6l8",
    slug: "dr-roochi-gupta-online-ib-igcse-a-level-economics-tutor",
    name: "Dr Roochi Gupta", email: "roochigupta4@gmail.com", phone: "+91 7296956056",
    headline: "Online IB DP, IGCSE and A Level Economics Tutor | PhD, 12 Years",
    bio: "Dr Roochi Gupta is an online Economics tutor with a PhD and 12 years of experience, teaching IB DP, Cambridge and Edexcel IGCSE, and AS and A Level Economics.",
    about: [
      "Dr Roochi Gupta is an online Economics tutor based in Surat, Gujarat, with 12 years of teaching experience and a PhD. Dr Gupta teaches IB DP Economics, Cambridge and Pearson Edexcel IGCSE Economics, and AS and A Level Economics.",
      "Lessons are one-to-one and online, planned around the student's syllabus, exam board and assessment calendar, from core microeconomic and macroeconomic theory to data-response and essay questions.",
      "Class times are arranged with each student.",
    ],
    exp: 12, rate: null, currency: "INR",
    education: "PhD",
    methodology: "One-to-one online Economics lessons planned around the student's syllabus and exam board, from core theory to data-response and essay questions.",
    availability: "Scheduled on request",
    languages: ["English"],
    tags: ["IB Economics tutor", "IGCSE Economics tutor", "A Level Economics tutor", "Edexcel Economics tutor", "Online Economics tutor"],
    quals: [
      { title: "PhD", description: "Doctoral degree." },
      { title: "12 Years of Teaching Experience", description: "IB DP, Cambridge and Pearson Edexcel IGCSE, and AS and A Level Economics." },
    ],
    countries: ["in"],
    subjects: [
      { name: "Economics", curriculum: "IB" },
      { name: "Economics", curriculum: "IGCSE" },
      { name: "Economics", curriculum: "IGCSE", level: "AS/A Level" },
    ],
    curriculums: [{ curriculum: "IB", programme: null, isPrimary: true }, { curriculum: "IB", programme: "DP" }, { curriculum: "IGCSE", programme: null }],
    place: { country: ["India", "IN"], state: "Gujarat", city: "Surat", tz: "Asia/Kolkata", area: "All over Surat" },
    faqs: [
      { question: "Which courses do you teach?", answer: "IB DP Economics, Cambridge and Pearson Edexcel IGCSE Economics, and AS and A Level Economics." },
      { question: "How much experience do you have?", answer: "12 years of teaching experience." },
      { question: "What are your qualifications?", answer: "I hold a PhD." },
      { question: "Are lessons online?", answer: "Yes, all lessons are one-to-one and online, at times arranged with each student." },
    ],
  },
  {
    app: "cmwvj46rq001sqm06rr38oc13",
    slug: "nilesh-arnaiya-online-ib-computer-science-maths-tutor",
    name: "Nilesh Arnaiya", email: "nilesharnaiya@gmail.com", phone: "+91 9167047994",
    headline: "Online IB Computer Science, IT, Maths and Python Tutor",
    bio: "Nilesh Arnaiya is an online IB Information Technology, Computer Science, Maths and Python tutor with an MSc from the University of the Witwatersrand and one-to-one mentoring since 2018.",
    about: [
      "Nilesh Arnaiya is an online tutor for IB Information Technology, Computer Science, Mathematics, Python and coding, based in Mumbai. Nilesh holds an MSc from the University of the Witwatersrand (2023).",
      "Nilesh taught IB Information Technology at a school in South Africa in 2022–2023 and has mentored engineers and students one-to-one on an online mentoring platform since 2018.",
      "Lessons are one-to-one and online, and cover course content as well as practical programming in Python. Nilesh is available on any day, at times arranged with each student.",
    ],
    // No figure on the form; 8 = one-to-one mentoring since 2018.
    exp: 8, rate: null, currency: "INR",
    education: "MSc, University of the Witwatersrand (2023)",
    methodology: "One-to-one online lessons that pair course content with practical programming in Python.",
    availability: "Any day, arranged with each student",
    languages: ["English"],
    tags: ["IB Computer Science tutor", "IB Information Technology tutor", "Python tutor", "Coding tutor", "IB Maths tutor"],
    quals: [
      { title: "MSc", description: "University of the Witwatersrand (2023)." },
      { title: "IB Information Technology Teacher", description: "At a school in South Africa, 2022–2023." },
      { title: "One-to-One Mentor Since 2018", description: "Mentoring engineers and students on an online mentoring platform." },
    ],
    countries: ["in"],
    subjects: [
      { name: "Computer Science", curriculum: "IB" },
      { name: "Information Technology", curriculum: "IB" },
      { name: "Mathematics", curriculum: "IB" },
      { name: "Python Programming", curriculum: "IB" },
    ],
    curriculums: [{ curriculum: "IB", programme: null, isPrimary: true }, { curriculum: "IB", programme: "DP" }],
    place: { country: ["India", "IN"], state: "Maharashtra", city: "Mumbai", tz: "Asia/Kolkata", area: "All over Mumbai" },
    faqs: [
      { question: "What do you teach?", answer: "IB Information Technology, Computer Science, Mathematics, Python and coding." },
      { question: "What teaching experience do you have?", answer: "I taught IB Information Technology at a school in South Africa in 2022–2023 and have mentored engineers and students one-to-one since 2018." },
      { question: "What are your qualifications?", answer: "An MSc from the University of the Witwatersrand (2023)." },
      { question: "When are you available?", answer: "Any day, at times arranged with each student." },
    ],
  },
  {
    app: "cmwqu3siy000vqm06v1fncm1y",
    slug: "bidipta-chatterjee-online-ib-igcse-biology-tutor",
    name: "Bidipta Chatterjee", email: "bidiptachatterjee20@gmail.com", phone: "+91 8335088505",
    headline: "Online IB DP Biology HL/SL, MYP Sciences and IGCSE Biology Tutor",
    bio: "Bidipta Chatterjee is an online IB DP Biology, MYP Sciences and IGCSE Biology tutor with 7 years of experience, also teaching CBSE and ICSE Science and Biology.",
    about: [
      "Bidipta Chatterjee is an online Biology and Science tutor based in Kolkata with 7 years of teaching experience. Bidipta teaches IB DP Biology at HL and SL, IB MYP Sciences and Biology for Grades 6–10, and Cambridge and Pearson Edexcel IGCSE Biology.",
      "Bidipta also teaches CBSE and ICSE Science for Grades 6–10 and Biology for Grades 11–12. Lessons are one-to-one and online, planned around the student's board and syllabus.",
      "Bidipta holds a B.Sc. (Hons) in Anthropology, with Zoology and Botany, from the University of Calcutta. Classes are scheduled on request, and fees range from ₹1,500 to ₹2,500 per hour.",
    ],
    exp: 7, rate: 1500, currency: "INR",
    education: "B.Sc. (Hons) Anthropology, with Zoology and Botany, University of Calcutta",
    methodology: "One-to-one online Biology and Science lessons planned around the student's board and syllabus, across IB, IGCSE, CBSE and ICSE.",
    availability: "Scheduled on request",
    languages: ["English"],
    tags: ["IB Biology tutor", "IB Biology HL tutor", "MYP Sciences tutor", "IGCSE Biology tutor", "Online Biology tutor Kolkata"],
    quals: [
      { title: "B.Sc. (Hons) Anthropology", description: "With Zoology and Botany, University of Calcutta." },
      { title: "7 Years of Teaching Experience", description: "IB DP Biology HL/SL, MYP Sciences, IGCSE Biology, and CBSE and ICSE Science and Biology." },
    ],
    countries: ["in"],
    subjects: [
      { name: "Biology", curriculum: "IB", level: "HL/SL" },
      { name: "MYP Sciences", curriculum: "IB", level: "Grades 6–10" },
      { name: "Biology", curriculum: "IGCSE" },
    ],
    curriculums: [{ curriculum: "IB", programme: null, isPrimary: true }, { curriculum: "IB", programme: "DP" }, { curriculum: "IB", programme: "MYP" }, { curriculum: "IGCSE", programme: null }],
    place: { country: ["India", "IN"], state: "West Bengal", city: "Kolkata", tz: "Asia/Kolkata", area: "All over Kolkata" },
    faqs: [
      { question: "Which courses do you teach?", answer: "IB DP Biology HL and SL, IB MYP Sciences and Biology, Cambridge and Edexcel IGCSE Biology, and CBSE and ICSE Science and Biology." },
      { question: "How much experience do you have?", answer: "7 years of teaching experience." },
      { question: "What are your qualifications?", answer: "A B.Sc. (Hons) in Anthropology, with Zoology and Botany, from the University of Calcutta." },
      { question: "What are your fees?", answer: "₹1,500 to ₹2,500 per hour." },
    ],
  },
];

// Signed up themselves (Google) before this batch. Their own slug, photo, rate, subjects and
// anything they wrote stay; blanks are filled and the headline is rewritten.
type Upgrade = {
  app: string; slug: string; headline: string; bio: string; about: string[];
  profile: { education: string; methodology: string; responseTime: string; availabilityText: string; languages: string[]; tags: string[] };
  quals: Qual[]; addFaqs: Faq[]; addSubjects: Subject[]; addCurriculums: Curr[]; area: string;
};

const UPGRADE: Upgrade[] = [
  {
    app: "cmxfokjdn058lqm6fvon7lkx8", slug: "sunny-bajaj",
    headline: "Online IB and IGCSE Physics and Maths Tutor | M.Sc. Physics, PhD Scholar at IIT Ropar",
    bio: "", about: [], // his own are kept
    profile: { education: "", methodology: "", responseTime: "", availabilityText: "", languages: [], tags: [] },
    quals: [
      { title: "Ph.D. in Physics (in progress)", description: "IIT Ropar, 2025–2030." },
      { title: "M.Sc. Physics", description: "Panjab University, Chandigarh (2021–2023), 7.5 CGPA." },
      { title: "Bachelor of Education (B.Ed.)", description: "Punjabi University, Patiala (2023–2025), 76%." },
      { title: "GATE Physics", description: "Qualified twice." },
      { title: "Teaching Eligibility", description: "CTET, HTET, AWES and KVS-NVS Tier-I for PGT Physics." },
    ],
    addFaqs: [
      { question: "Which subjects do you teach?", answer: "IB Physics and Mathematics, MYP and PYP Mathematics, and IGCSE Mathematics, Physics and Combined Science." },
      { question: "What are your qualifications?", answer: "An M.Sc. in Physics from Panjab University and a B.Ed. from Punjabi University, Patiala. I am pursuing a Ph.D. in Physics at IIT Ropar and have qualified GATE Physics twice." },
      { question: "When are you available?", answer: "Weekday evenings after 6 PM, online." },
    ],
    addSubjects: [], addCurriculums: [], area: "All over Zirakpur",
  },
  {
    app: "cmx8155dj00c3qm06642ngkov", slug: "anindya-tiwari",
    headline: "Online IB DP English A and A Level English General Paper Tutor",
    bio: "Anindya Tiwari is an online IB DP English tutor with an M.A. in English, teaching English A: Literature, English A: Language and Literature and AS/A Level English General Paper.",
    about: [
      "Anindya Tiwari is an online English tutor with an M.A. in English and 5 years of teaching experience. Anindya teaches IB DP English A: Literature and English A: Language and Literature, and AS and A Level English General Paper.",
      "Anindya also works with IB MYP, IB PYP and Cambridge IGCSE English students. Lessons are one-to-one and online, and work on close reading, textual analysis and essay writing for the student's course and assessments.",
      "Classes are held in the evenings, after 6–7 PM IST, and fees are ₹2,000 per hour.",
    ],
    profile: {
      education: "M.A. English",
      methodology: "One-to-one online English lessons built on close reading, textual analysis and essay writing for the student's course and assessments.",
      responseTime: "< 30 mins", availabilityText: "Evenings, after 6–7 PM IST", languages: ["English"],
      tags: ["IB English A tutor", "IB English Literature tutor", "IB English Language and Literature tutor", "A Level English General Paper tutor", "Online English tutor"],
    },
    quals: [
      { title: "M.A. English", description: "Master of Arts in English." },
      { title: "5 Years of Teaching Experience", description: "IB DP English A and AS/A Level English General Paper." },
    ],
    addFaqs: [
      { question: "Which courses do you teach?", answer: "IB DP English A: Literature, IB DP English A: Language and Literature, and AS and A Level English General Paper." },
      { question: "What are your qualifications?", answer: "An M.A. in English." },
      { question: "When are you available?", answer: "In the evenings, after 6–7 PM IST, online." },
      { question: "What are your fees?", answer: "₹2,000 per hour." },
    ],
    addSubjects: [{ name: "English A: Literature", curriculum: "IB" }, { name: "English General Paper", curriculum: "IGCSE", level: "AS/A Level" }],
    addCurriculums: [{ curriculum: "IB", programme: "MYP" }, { curriculum: "IB", programme: "PYP" }, { curriculum: "IGCSE", programme: null }],
    area: "All over Delhi",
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

  const data = {
    displayName: t.name, email, phone: t.phone, status: "active" as const, headline: t.headline, bio: t.bio, about: t.about.join("\n\n"),
    experienceYears: t.exp, rating: 4, hourlyRate: t.rate, currency: t.currency, verified: true, approved: true, faqs: t.faqs, deletedAt: null,
  };
  const profile = {
    education: t.education, methodology: t.methodology, responseTime: "< 30 mins", availabilityText: t.availability,
    languages: t.languages, tags: t.tags,
    metadata: { teachingModes: ["online"], qualifications: t.quals, countriesCovered: t.countries, visibilityPlacements: [] },
  };

  await prisma.$transaction(async (tx) => {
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
        homeTutoringAvailable: false, onlineTutoringAvailable: true, isPrimary: true, notes: "Online sessions only." },
    });
    await tx.jobApplication.update({ where: { id: t.app }, data: { status: "shortlisted", adminNotes: notes(t.slug, email) } });
    await tx.auditLog.create({
      data: { action: existingUser ? "tutor.login.reset" : "tutor.login.create", entityType: "User", entityId: user.id,
        metadata: { tutorId: tutor.id, email, reason: "Default password issued with the December tutor batch.", source: SOURCE } },
    });
  }, TX);
}

async function writeUpgrade(u: Upgrade, passwordHash: string) {
  const t = await prisma.tutor.findUnique({ where: { slug: u.slug }, include: { profile: true, locations: true, owner: { select: { id: true, email: true, accountType: true } } } });
  if (!t?.owner || t.owner.accountType !== "tutor") throw new Error(`${u.slug}: expected a linked tutor login`);
  const owner = t.owner;
  const have = (Array.isArray(t.faqs) ? t.faqs : []) as Faq[];
  const faqs = [...have, ...u.addFaqs.filter((f) => !have.some((h) => h.question === f.question))];
  const meta = (t.profile?.metadata ?? {}) as Record<string, unknown>;
  const blank = <T,>(now: T | null | undefined, next: T) => (now == null || (typeof now === "string" && !now.trim()) || (Array.isArray(now) && !now.length) ? next : now);
  const p = t.profile;
  const profile = {
    education: blank(p?.education, u.profile.education) || null, methodology: blank(p?.methodology, u.profile.methodology) || null,
    responseTime: blank(p?.responseTime, u.profile.responseTime) || null, availabilityText: blank(p?.availabilityText, u.profile.availabilityText) || null,
    languages: blank(p?.languages, u.profile.languages), tags: blank(p?.tags, u.profile.tags),
    metadata: { ...meta, qualifications: blank(meta.qualifications as Qual[] | undefined, u.quals), visibilityPlacements: meta.visibilityPlacements ?? [] } as object,
  };

  await prisma.$transaction(async (tx) => {
    await tx.tutor.update({
      where: { id: t.id },
      data: { headline: u.headline, bio: blank(t.bio, u.bio) || null, about: blank(t.about, u.about.join("\n\n")) || null, faqs, rating: 4, verified: true, approved: true, status: "active" },
    });
    await tx.tutorProfile.upsert({ where: { tutorId: t.id }, create: { tutorId: t.id, ...profile }, update: profile });
    if (u.addSubjects.length) {
      await tx.tutorSubject.createMany({
        skipDuplicates: true,
        data: u.addSubjects.map((s, i) => ({ tutorId: t.id, subjectName: s.name, subjectSlug: slugify(s.name), curriculum: s.curriculum, level: s.level ?? null, priority: 10 + i })),
      });
    }
    if (u.addCurriculums.length) {
      await tx.tutorCurriculum.createMany({ skipDuplicates: true, data: u.addCurriculums.map((c) => ({ tutorId: t.id, curriculum: c.curriculum, programme: c.programme, isPrimary: false })) });
    }
    const noArea = t.locations.filter((l) => !l.areaName).map((l) => l.id);
    if (noArea.length) await tx.tutorLocation.updateMany({ where: { id: { in: noArea } }, data: { areaName: u.area, areaSlug: slugify(u.area) } });
    if (t.locations.length && !t.locations.some((l) => l.isPrimary)) await tx.tutorLocation.update({ where: { id: t.locations[0]!.id }, data: { isPrimary: true } });
    await tx.user.update({ where: { id: owner.id }, data: { passwordHash } });
    await tx.jobApplication.update({ where: { id: u.app }, data: { status: "shortlisted", adminNotes: notes(u.slug, owner.email) } });
    // hasKnownPassword() reads this row: without it a Google-made account still counts as "no password".
    await tx.auditLog.create({
      data: { action: "tutor.login.reset", entityType: "User", entityId: owner.id,
        metadata: { tutorId: t.id, reason: "Default password issued with the December tutor batch.", source: SOURCE } },
    });
  }, TX);
}

(async () => {
  console.log(WRITE ? "WRITING" : "DRY RUN");
  if (WRITE) {
    const policy = validatePasswordPolicy(PASSWORD);
    if (!policy.valid) throw new Error(`--password= is missing or fails the password policy: ${policy.errors.join(" ")}`);
  }
  const bios = [...NEW, ...UPGRADE].filter((t) => t.bio.length > 200).map((t) => `${t.slug}: bio ${t.bio.length}c`);
  if (bios.length) throw new Error(bios.join("; "));

  const apps = await prisma.jobApplication.findMany({ where: { id: { in: [...NEW, ...UPGRADE].map((t) => t.app) } }, select: { id: true, email: true, status: true, adminNotes: true } });
  for (const t of NEW) {
    const app = apps.find((a) => a.id === t.app);
    if (!app || app.email.toLowerCase() !== t.email) throw new Error(`${t.slug}: application ${t.app} does not match ${t.email}`);
    const exists = await prisma.tutor.findUnique({ where: { slug: t.slug }, select: { id: true } });
    console.log(`new  ${exists ? "update" : "create"} ${t.name} <${t.email}> ${t.phone} -> ${t.slug} (${t.about.join(" ").split(/\s+/).length}w)`);
  }
  for (const u of UPGRADE) console.log(`fill ${u.slug}: headline, blanks, +${u.addFaqs.length} FAQs, +${u.addSubjects.length} subjects, default password`);

  // Everybody still unverified. A soft-deleted row is not a tutor any more.
  const unverified = await prisma.tutor.findMany({
    where: { verified: false, deletedAt: null },
    select: { id: true, slug: true, displayName: true, status: true, rating: true, _count: { select: { reviews: true } } },
  });
  const keepRating = unverified.filter((t) => t._count.reviews > 0);
  const toFour = unverified.filter((t) => t._count.reviews === 0);
  console.log(`verify ${unverified.length} tutors: rating 4 for ${toFour.length}, rating kept for ${keepRating.map((t) => `${t.displayName} (${t.rating}, ${t._count.reviews} reviews)`).join(", ") || "none"}`);
  console.log(`  drafts among them (stay unpublished): ${unverified.filter((t) => t.status !== "active").map((t) => t.displayName).join(", ") || "none"}`);

  if (!WRITE) return prisma.$disconnect();

  // Enough to put every changed row back by hand. tmp/ is git-ignored.
  const before = {
    at: new Date().toISOString(), apps, unverified,
    upgraded: await prisma.tutor.findMany({ where: { slug: { in: UPGRADE.map((u) => u.slug) } }, include: { profile: true, subjects: true, curriculums: true, locations: true, owner: { select: { id: true, passwordHash: true } } } }),
  };
  mkdirSync("tmp", { recursive: true });
  writeFileSync("tmp/new-tutors-dec-backup.json", JSON.stringify(before, null, 1));

  const passwordHash = await hashPassword(PASSWORD);
  for (const t of NEW) { await writeNew(t, passwordHash); console.log("ok  ", url(t.slug)); }
  for (const u of UPGRADE) { await writeUpgrade(u, passwordHash); console.log("ok  ", url(u.slug)); }
  const four = await prisma.tutor.updateMany({ where: { id: { in: toFour.map((t) => t.id) } }, data: { verified: true, rating: 4 } });
  const kept = await prisma.tutor.updateMany({ where: { id: { in: keepRating.map((t) => t.id) } }, data: { verified: true } });
  console.log(`verified ${four.count + kept.count} tutors (${four.count} set to rating 4)`);
  console.log(`still unverified: ${await prisma.tutor.count({ where: { verified: false, deletedAt: null } })}`);
  await prisma.$disconnect();

  // A direct write skips the console's revalidation, and the site holds the tutor list for 6 hours:
  // /tutors/ kept saying 117 until this ran. Same tags as TUTOR_LIST_TAGS.
  const secret = process.env.REVALIDATION_SECRET?.trim();
  if (!secret) return console.log("REVALIDATION_SECRET not set: /tutors/ stays stale for up to 6 hours.");
  const res = await fetch("https://www.ibgram.com/api/revalidate/", {
    method: "POST",
    headers: { "content-type": "application/json", "x-revalidation-secret": secret },
    body: JSON.stringify({ tags: ["cms:tutors", "cms:tutor-visibility", "seo:sitemap"], paths: ["/tutors/"], expireNow: true, reason: SOURCE }),
  });
  console.log(`site cache refresh: ${res.status}`);
})().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await prisma.$disconnect(); process.exit(1); });
