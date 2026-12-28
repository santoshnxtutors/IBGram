// 23 December: ten tutor applications become live profiles with a login, verified, rating 4.
// Written from the application form only (Priya Kumari skipped: looks like the existing Priyanka Kumari profile).
// The password is never in this file (the repo is public): pass it with --password=.
//   npx tsx --env-file=.env scripts/new-tutors/batch-dec23.ts                       # dry run
//   npx tsx --env-file=.env scripts/new-tutors/batch-dec23.ts --write --password=…
import { PrismaClient, type Curriculum } from "@prisma/client";
import { hashPassword, validatePasswordPolicy } from "@ibgram/authentication";
import { storedProfileVerdict } from "../../src/lib/tutor/publish-gate";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");
const PASSWORD = process.argv.find((a) => a.startsWith("--password="))?.slice(11) ?? "";
const SOURCE = "scripts/new-tutors/batch-dec23.ts";
const ISSUED = "23 Dec 2026";
const REASON = "Temp password issued with the 23 December tutor batch.";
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
  exp: number | null; rate: number | null; currency: string;
  education: string; methodology: string; availability: string; languages: string[]; tags: string[];
  quals: Qual[]; countries: string[]; subjects: Subject[]; curriculums: Curr[]; place: Place; modes: Mode[]; faqs: Faq[];
};

const ONLINE = "One-to-one online lessons planned around the student's syllabus and upcoming assessments.";
const NEW: Seed[] = [
  {
    app: "cmxyvt7e50lz7qmzhyrv5gd1g", slug: "mir-zarif-hossain-online-igcse-a-level-maths-physics-chemistry-tutor",
    name: "Mir Zarif Hossain", email: "zarif.zhproductions@gmail.com", phone: "+880 1756646533",
    headline: "Online IGCSE and A Level Maths, Physics and Chemistry Tutor",
    bio: "Mir Zarif Hossain is an online IGCSE and A Level Maths, Physics and Chemistry tutor in Dhaka with 3 years of one-to-one tutoring, teaching from past papers and mark schemes.",
    about: [
      "Mir Zarif Hossain is an online tutor based in Dhaka, Bangladesh, with about three years of one-to-one tutoring experience, now teaching students in Qatar, Europe and South Asia. Mir Zarif teaches IGCSE Mathematics, Physics and Chemistry for both Pearson Edexcel (4MA1, 4PH1, 4CH1) and Cambridge (0580, 0625, 0620), and A Level and Edexcel International A Level Maths (P1 to P4, M1, S1), Physics and Chemistry.",
      "Lessons are built around past papers and mark schemes, so students see exactly where they lose marks; one student went from a C to an A in three months. Classes run on Google Meet with a shared whiteboard, and a short written summary follows each lesson. Mir Zarif's own Edexcel International A Level results (2026) are Maths A*, Physics A and Chemistry A.",
      "Lessons are available every afternoon and evening, including weekends (GMT+6), and fees are $15 per hour.",
    ],
    exp: 3, rate: 15, currency: "USD",
    education: "Edexcel International A Levels (2026): Mathematics A*, Physics A, Chemistry A",
    methodology: "Past papers and mark schemes in every lesson, on Google Meet with a shared whiteboard, and a short written summary after each lesson.",
    availability: "Afternoons and evenings every day, including weekends (GMT+6)", languages: ["English"],
    tags: ["IGCSE Maths tutor", "IGCSE Physics tutor", "IGCSE Chemistry tutor", "A Level Maths tutor", "Edexcel IAL tutor", "Online tutor Dhaka"],
    quals: [
      { title: "Edexcel International A Levels (2026)", description: "Mathematics A*, Physics A, Chemistry A." },
      { title: "3 Years of One-to-One Tutoring", description: "Online students in Qatar, Europe and South Asia." },
    ],
    countries: ["bd"],
    subjects: [{ name: "Mathematics", curriculum: "IGCSE", level: "IGCSE and A Level" }, { name: "Physics", curriculum: "IGCSE", level: "IGCSE and A Level" }, { name: "Chemistry", curriculum: "IGCSE", level: "IGCSE and A Level" }],
    curriculums: [{ curriculum: "IGCSE", programme: null, isPrimary: true }],
    place: { country: ["Bangladesh", "BD"], state: "Dhaka Division", city: "Dhaka", tz: "Asia/Dhaka", area: "All over Dhaka" }, modes: ["online"],
    faqs: [
      { question: "Which boards do you teach?", answer: "Pearson Edexcel and Cambridge IGCSE, A Level and Edexcel International A Level." },
      { question: "How are lessons run?", answer: "On Google Meet with a shared whiteboard, built around past papers and mark schemes, with a written summary after each lesson." },
      { question: "When are you available?", answer: "Afternoons and evenings every day, including weekends (GMT+6)." },
      { question: "What are your fees?", answer: "$15 per hour." },
    ],
  },
  {
    app: "cmxyvj2fg0lyqqmzhcsw87fn1", slug: "ankit-gupta-online-ib-igcse-maths-tutor",
    name: "Ankit Gupta", email: "ankitg@sis.edu.in", phone: "+91 7621046858",
    headline: "Online IB MYP and DP Maths AA and AI Tutor | 10 Years",
    bio: "Ankit Gupta is an online IB Mathematics tutor with 10 years of experience, teaching MYP 1 to 5, DP Analysis and Approaches and Applications and Interpretation at SL and HL, and IGCSE Maths.",
    about: [
      "Ankit Gupta is an IB Mathematics educator based in Hyderabad, Telangana, with 10 years of experience. Ankit teaches the IB Middle Years Programme (MYP 1 to 5) and the Diploma Programme, including Mathematics: Analysis and Approaches and Applications and Interpretation at both SL and HL, as well as Pearson Edexcel International GCSE Mathematics.",
      "Lessons focus on conceptual understanding, mathematical reasoning, problem solving and real-world application rather than rote learning, using GeoGebra, Desmos and other digital tools. Ankit supports students with diverse learning needs through differentiated teaching, personalised feedback and targeted practice. Ankit holds an M.Tech in Electrical Engineering from SVNIT, Surat.",
      "Classes are available on weekdays after 5 PM and all day at weekends, and fees are ₹2,000 to ₹3,000 per hour.",
    ],
    exp: 10, rate: 2000, currency: "INR",
    education: "M.Tech in Electrical Engineering, Sardar Vallabhbhai National Institute of Technology (SVNIT), Surat",
    methodology: "Concept-first lessons with GeoGebra and Desmos, differentiated practice and personalised feedback.",
    availability: "Weekdays after 5 PM, weekends all day", languages: ["English"],
    tags: ["IB Maths tutor", "IB Maths AA tutor", "IB Maths AI tutor", "MYP Maths tutor", "IGCSE Maths tutor", "IB tutor Hyderabad"],
    quals: [
      { title: "M.Tech in Electrical Engineering", description: "SVNIT, Surat." },
      { title: "10 Years of IB Mathematics Teaching", description: "MYP 1 to 5 and DP AA and AI at SL and HL." },
    ],
    countries: ["in"],
    subjects: [
      { name: "Mathematics AA", curriculum: "IB", level: "HL and SL" }, { name: "Mathematics AI", curriculum: "IB", level: "HL and SL" },
      { name: "MYP Mathematics", curriculum: "IB", level: "MYP" }, { name: "Mathematics", curriculum: "IGCSE", level: "IGCSE (Pearson Edexcel)" },
    ],
    curriculums: [{ curriculum: "IB", programme: null, isPrimary: true }, { curriculum: "IB", programme: "DP" }, { curriculum: "IB", programme: "MYP" }, { curriculum: "IGCSE", programme: null }],
    place: { country: ["India", "IN"], state: "Telangana", city: "Hyderabad", tz: "Asia/Kolkata", area: "All over Hyderabad" }, modes: ["online"],
    faqs: [
      { question: "What do you teach?", answer: "IB MYP Mathematics (MYP 1 to 5), IB DP Maths AA and AI at SL and HL, and Pearson Edexcel IGCSE Mathematics." },
      { question: "How do you teach?", answer: "Concept first, with GeoGebra, Desmos and targeted practice, adapted to each student." },
      { question: "When are you available?", answer: "Weekdays after 5 PM and all day at weekends, online." },
      { question: "What are your fees?", answer: "₹2,000 to ₹3,000 per hour." },
    ],
  },
  {
    app: "cmxy4kiqn0fopqmzh3x8gu46q", slug: "mahek-kothari-online-ib-myp-igcse-maths-tutor",
    name: "Mahek Kothari", email: "mahekkothari23@gmail.com", phone: "+91 7977235091",
    headline: "Online IB MYP and IGCSE Maths Tutor | 4 Years",
    bio: "Mahek Kothari is an online IB MYP Mathematics tutor with 4 years of classroom experience across Grades 7 to 10, also teaching Cambridge and Edexcel IGCSE Mathematics.",
    about: [
      "Mahek Kothari is an IB MYP Mathematics educator based in Surat, Gujarat, with four years of classroom teaching experience across Grades 7 to 10 (MYP Years 2 to 5). Mahek also teaches Cambridge IGCSE Mathematics 0580 (Extended) and Pearson Edexcel International GCSE Mathematics 4MA1, and has tutored students from diverse international backgrounds online.",
      "Lessons build strong conceptual understanding and problem-solving skills so students apply mathematics with confidence rather than by rote, and include support with school assessments and MYP eAssessment preparation. Mahek holds a B.Sc. in IT from Mumbai University and is a Google Certified Educator (Levels 1 and 2), using digital tools to keep online lessons interactive.",
      "Classes are available on weekdays after 6 PM and all day on Saturday and Sunday, and fees are ₹2,000 to ₹2,500 per hour.",
    ],
    exp: 4, rate: 2000, currency: "INR",
    education: "B.Sc. IT, Mumbai University; Google Certified Educator, Levels 1 and 2",
    methodology: "Concept-first, interactive online lessons with digital tools, school assessment support and MYP eAssessment preparation.",
    availability: "Weekdays after 6 PM, Saturday and Sunday all day", languages: ["English"],
    tags: ["MYP Maths tutor", "MYP eAssessment tutor", "IGCSE Maths tutor", "IGCSE 0580 tutor", "Edexcel 4MA1 tutor", "Maths tutor Surat"],
    quals: [
      { title: "B.Sc. IT", description: "Mumbai University." },
      { title: "Google Certified Educator", description: "Levels 1 and 2." },
      { title: "4 Years of MYP Mathematics Teaching", description: "Grades 7 to 10, including eAssessment preparation." },
    ],
    countries: ["in"],
    subjects: [{ name: "MYP Mathematics", curriculum: "IB", level: "MYP Years 2 to 5" }, { name: "Mathematics", curriculum: "IGCSE", level: "Extended (0580) and Edexcel 4MA1" }],
    curriculums: [{ curriculum: "IB", programme: null, isPrimary: true }, { curriculum: "IB", programme: "MYP" }, { curriculum: "IGCSE", programme: null }],
    place: { country: ["India", "IN"], state: "Gujarat", city: "Surat", tz: "Asia/Kolkata", area: "All over Surat" }, modes: ["online"],
    faqs: [
      { question: "What do you teach?", answer: "IB MYP Mathematics (Years 2 to 5), Cambridge IGCSE Mathematics 0580 Extended and Pearson Edexcel IGCSE Mathematics 4MA1." },
      { question: "Do you help with MYP eAssessment?", answer: "Yes, along with school assessments." },
      { question: "When are you available?", answer: "Weekdays after 6 PM and all day at weekends, online." },
      { question: "What are your fees?", answer: "₹2,000 to ₹2,500 per hour." },
    ],
  },
  {
    app: "cmxxbmvvi09j5qmzhaliwag7t", slug: "sanya-malik-online-a-level-psychology-tutor",
    name: "Sanya Malik", email: "maliksanya385@gmail.com", phone: "+91 9810575558",
    headline: "Online A Level and Class 11 and 12 Psychology Tutor | MA Psychology",
    bio: "Sanya Malik is an online Psychology tutor in Delhi with an MA in Psychology and 4 years of experience, teaching A Level, Class 11 and 12 (CBSE and ICSE) and undergraduate Psychology.",
    about: [
      "Sanya Malik is an online Psychology tutor based in Delhi with 4 years of experience and an MA in Psychology. Sanya teaches A Level Psychology, Class 11 and 12 Psychology for CBSE and ICSE students, and undergraduate Psychology.",
      "Lessons are one-to-one and online, available on all days of the week, and fees are ₹1,200 per hour.",
    ],
    exp: 4, rate: 1200, currency: "INR",
    education: "MA Psychology, JIMS Rohini", methodology: ONLINE, availability: "All days of the week", languages: ["English"],
    tags: ["A Level Psychology tutor", "Psychology tutor", "Class 12 Psychology tutor", "Online Psychology tutor", "Psychology tutor Delhi"],
    quals: [{ title: "MA Psychology", description: "JIMS Rohini." }, { title: "4 Years of Experience", description: "A Level, Class 11 and 12 and undergraduate Psychology." }],
    countries: ["in"],
    subjects: [{ name: "Psychology", curriculum: "IGCSE", level: "A Level" }],
    curriculums: [{ curriculum: "IGCSE", programme: null, isPrimary: true }],
    place: { country: ["India", "IN"], state: "Delhi", city: "Delhi", tz: "Asia/Kolkata", area: "All over Delhi" }, modes: ["online"],
    faqs: [
      { question: "What do you teach?", answer: "A Level Psychology, Class 11 and 12 Psychology (CBSE and ICSE) and undergraduate Psychology." },
      { question: "When are you available?", answer: "All days of the week, online." },
      { question: "What are your fees?", answer: "₹1,200 per hour." },
    ],
  },
  {
    app: "cmxvhb372007tqmlmpy4y76xh", slug: "manu-kupani-online-igcse-a-level-science-tutor",
    name: "Manu Kupani", email: "kupanimanu@gmail.com", phone: "+91 7986925800",
    headline: "Online IGCSE Science and A Level Biology and Chemistry Tutor | PhD",
    bio: "Manu Kupani is an online Science tutor with a PhD and 3 years of experience, teaching IGCSE Combined and Triple Science, A Level Biology and Chemistry, and CBSE and ICSE Sciences.",
    about: [
      "Manu Kupani is an online Science tutor based in Greater Noida, Uttar Pradesh, with 3 years of experience and a PhD from Guru Nanak Dev University. Manu teaches Pearson Edexcel IGCSE Combined Science and Triple Sciences, A Level Biology and Chemistry, and all Sciences for CBSE and ICSE students.",
      "Lessons are one-to-one and online, on weekdays from 3 to 6 PM, and fees are ₹1,500 per hour.",
    ],
    exp: 3, rate: 1500, currency: "INR",
    education: "PhD, Guru Nanak Dev University", methodology: ONLINE, availability: "Weekdays, 3 PM to 6 PM", languages: ["English"],
    tags: ["IGCSE Science tutor", "IGCSE Combined Science tutor", "A Level Biology tutor", "A Level Chemistry tutor", "Science tutor Greater Noida"],
    quals: [{ title: "PhD", description: "Guru Nanak Dev University." }, { title: "3 Years of Experience", description: "IGCSE, A Level, CBSE and ICSE Sciences." }],
    countries: ["in"],
    subjects: [
      { name: "Combined Science", curriculum: "IGCSE", level: "IGCSE (Pearson Edexcel)" }, { name: "Biology", curriculum: "IGCSE", level: "IGCSE and A Level" },
      { name: "Chemistry", curriculum: "IGCSE", level: "IGCSE and A Level" }, { name: "Physics", curriculum: "IGCSE", level: "IGCSE" },
    ],
    curriculums: [{ curriculum: "IGCSE", programme: null, isPrimary: true }],
    place: { country: ["India", "IN"], state: "Uttar Pradesh", city: "Greater Noida", tz: "Asia/Kolkata", area: "All over Greater Noida" }, modes: ["online"],
    faqs: [
      { question: "What do you teach?", answer: "Pearson Edexcel IGCSE Combined and Triple Science, A Level Biology and Chemistry, and CBSE and ICSE Sciences." },
      { question: "When are you available?", answer: "Weekdays from 3 to 6 PM, online." },
      { question: "What are your fees?", answer: "₹1,500 per hour." },
    ],
  },
  {
    app: "cmxt5c82100euqma9qp2jpbct", slug: "burcu-alar-online-ib-igcse-a-level-biology-tutor",
    name: "Burcu Alar", email: "burcualar@gmail.com", phone: "+90 5304262571",
    headline: "Online IB DP Biology, MYP Science, IGCSE and A Level Tutor | 25+ Years",
    bio: "Burcu Alar is an online Biology and Science tutor with 25+ years of teaching, academic leadership and tutoring experience, teaching IB DP Biology, MYP Science, IGCSE and A Level.",
    about: [
      "Burcu Alar is an online Biology and Science tutor based in Ankara, Türkiye, with more than 25 years of Biology and Science teaching, academic leadership and online tutoring experience, including service as a founding high school principal and tutor mentor.",
      "Burcu teaches IB DP Biology at HL and SL, IB MYP Science, Cambridge IGCSE Biology and Chemistry, Cambridge A Level Biology, and Pearson Edexcel IGCSE Biology and Chemistry. Burcu holds a Master of Education in Gifted and Talented Education from Monash University.",
      "Online lessons are arranged flexibly on Türkiye time, and fees are $50 per hour, negotiable.",
    ],
    exp: 26, rate: 50, currency: "USD",
    education: "Master of Education in Gifted and Talented Education, Monash University", methodology: ONLINE,
    availability: "Flexible, by arrangement (Türkiye time)", languages: ["English"],
    tags: ["IB Biology tutor", "IB Biology HL tutor", "MYP Science tutor", "IGCSE Biology tutor", "IGCSE Chemistry tutor", "A Level Biology tutor"],
    quals: [
      { title: "Master of Education in Gifted and Talented Education", description: "Monash University." },
      { title: "Founding High School Principal", description: "Academic leadership and tutor mentoring." },
      { title: "25+ Years of Experience", description: "Biology and Science teaching and online tutoring." },
    ],
    countries: ["tr"],
    subjects: [
      { name: "Biology", curriculum: "IB", level: "HL and SL" }, { name: "MYP Sciences", curriculum: "IB", level: "MYP" },
      { name: "Biology", curriculum: "IGCSE", level: "IGCSE and A Level" }, { name: "Chemistry", curriculum: "IGCSE", level: "IGCSE" },
    ],
    curriculums: [{ curriculum: "IB", programme: null, isPrimary: true }, { curriculum: "IB", programme: "DP" }, { curriculum: "IB", programme: "MYP" }, { curriculum: "IGCSE", programme: null }],
    place: { country: ["Turkey", "TR"], state: "Ankara", city: "Ankara", tz: "Europe/Istanbul", area: "All over Ankara" }, modes: ["online"],
    faqs: [
      { question: "What do you teach?", answer: "IB DP Biology HL and SL, MYP Science, Cambridge and Edexcel IGCSE Biology and Chemistry, and Cambridge A Level Biology." },
      { question: "How much experience do you have?", answer: "More than 25 years, including time as a founding high school principal and tutor mentor." },
      { question: "When are you available?", answer: "Flexibly by arrangement, on Türkiye time." },
      { question: "What are your fees?", answer: "$50 per hour, negotiable." },
    ],
  },
  {
    app: "cmxt227kp00akqmkhgvq732ee", slug: "rajni-devi-physics-maths-tutor-jammu",
    name: "Rajni Devi", email: "rajnidevi2159@gmail.com", phone: "+91 7889371463",
    headline: "Physics, Maths and Hindi Tutor in Jammu | M.Sc. Physics",
    bio: "Rajni Devi is a Physics, Mathematics and Hindi tutor in Jammu with an M.Sc. in Physics, teaching A Level and CBSE and ICSE students online and in hybrid lessons.",
    about: [
      "Rajni Devi is a tutor based in Jammu, Jammu and Kashmir, with an M.Sc. in Physics from the University of Jammu. Rajni teaches Physics and Mathematics for A Level and for CBSE and ICSE students, and Hindi.",
      "Lessons run online or in a hybrid format, with availability through the day, and fees are ₹500 to ₹1,000 per hour.",
    ],
    exp: null, rate: 500, currency: "INR",
    education: "M.Sc. Physics, University of Jammu", methodology: "One-to-one lessons, online or hybrid, planned around the student's syllabus.",
    availability: "Full day", languages: ["English", "Hindi"],
    tags: ["Physics tutor Jammu", "Maths tutor Jammu", "A Level Physics tutor", "Hindi tutor", "CBSE Physics tutor"],
    quals: [{ title: "M.Sc. Physics", description: "University of Jammu." }],
    countries: ["in"],
    subjects: [{ name: "Physics", curriculum: "IGCSE", level: "A Level" }, { name: "Mathematics", curriculum: "IGCSE", level: "A Level" }, { name: "Hindi", curriculum: "IGCSE", level: "CBSE and ICSE" }],
    curriculums: [{ curriculum: "IGCSE", programme: null, isPrimary: true }],
    place: { country: ["India", "IN"], state: "Jammu and Kashmir", city: "Jammu", tz: "Asia/Kolkata", area: "All over Jammu" }, modes: ["online", "hybrid"],
    faqs: [
      { question: "What do you teach?", answer: "Physics and Mathematics for A Level, CBSE and ICSE, and Hindi." },
      { question: "Are lessons online?", answer: "Online or hybrid, with availability through the day." },
      { question: "What are your fees?", answer: "₹500 to ₹1,000 per hour." },
    ],
  },
  {
    app: "cmxrxvuab01rdqmlq8oyc9vbv", slug: "vianca-choudhary-online-ib-igcse-maths-tutor",
    name: "Vianca Choudhary", email: "choudharyvianca@gmail.com", phone: "+91 9930070697",
    headline: "Online IB and IGCSE Maths Tutor | BE Computer Science, RVCE",
    bio: "Vianca Choudhary is an online Mathematics tutor in Mumbai with 2 years of experience tutoring IB PYP, MYP and DP, Cambridge and Edexcel IGCSE, and A Level students.",
    about: [
      "Vianca Choudhary is an online Mathematics tutor based in Mumbai, Maharashtra, who has tutored IB and IGCSE students for the past two years. Vianca teaches Mathematics across the IB PYP, MYP and DP, Cambridge and Pearson Edexcel IGCSE, and A Level, with a focus on helping students understand concepts.",
      "Vianca holds a BE in Computer Science from RVCE. Classes are available on weekdays after 6 PM and all day at weekends, and fees are ₹2,500 per hour.",
    ],
    exp: 2, rate: 2500, currency: "INR",
    education: "BE in Computer Science, RVCE", methodology: "One-to-one online lessons focused on understanding concepts.",
    availability: "Weekdays after 6 PM, weekends all day", languages: ["English"],
    tags: ["IB Maths tutor", "MYP Maths tutor", "IGCSE Maths tutor", "A Level Maths tutor", "Maths tutor Mumbai"],
    quals: [{ title: "BE in Computer Science", description: "RVCE." }, { title: "2 Years of IB and IGCSE Tutoring", description: "Mathematics." }],
    countries: ["in"],
    subjects: [{ name: "Mathematics", curriculum: "IB", level: "PYP, MYP and DP" }, { name: "Mathematics", curriculum: "IGCSE", level: "IGCSE and A Level" }],
    curriculums: [{ curriculum: "IB", programme: null, isPrimary: true }, { curriculum: "IB", programme: "DP" }, { curriculum: "IB", programme: "MYP" }, { curriculum: "IB", programme: "PYP" }, { curriculum: "IGCSE", programme: null }],
    place: { country: ["India", "IN"], state: "Maharashtra", city: "Mumbai", tz: "Asia/Kolkata", area: "All over Mumbai" }, modes: ["online"],
    faqs: [
      { question: "What do you teach?", answer: "Mathematics for IB PYP, MYP and DP, Cambridge and Edexcel IGCSE, and A Level." },
      { question: "When are you available?", answer: "Weekdays after 6 PM and all day at weekends, online." },
      { question: "What are your fees?", answer: "₹2,500 per hour." },
    ],
  },
  {
    app: "cmxris99v02ndqmf5666bgttz", slug: "gazia-khan-online-igcse-accounting-tutor",
    name: "Gazia Khan", email: "gaziakhan04@gmail.com", phone: "+91 7470714095",
    headline: "Online IGCSE and IB Accounting Tutor | PhD, 11 Years",
    bio: "Gazia Khan is an online Accounting tutor with a PhD and 11 years of experience, teaching IGCSE, IB and CBSE and ICSE students with a focus on strong subject foundations.",
    about: [
      "Gazia Khan is an online Accounting tutor based in Vidisha, Madhya Pradesh, with 11 years of experience and a PhD from Barkatullah University. Gazia teaches Accounting to Cambridge and Pearson Edexcel IGCSE, IB and CBSE and ICSE students.",
      "Lessons build a strong subject base, which is what Gazia's students credit for their results. Class times are arranged with each student, and fees are ₹700 to ₹1,000 per hour.",
    ],
    exp: 11, rate: 700, currency: "INR",
    education: "PhD, Barkatullah University", methodology: "One-to-one online lessons that build a strong subject foundation.",
    availability: "Scheduled on request", languages: ["English"],
    tags: ["IGCSE Accounting tutor", "Accounting tutor", "Online Accounting tutor", "CBSE Accountancy tutor"],
    quals: [{ title: "PhD", description: "Barkatullah University." }, { title: "11 Years of Experience", description: "Accounting." }],
    countries: ["in"],
    subjects: [{ name: "Accounting", curriculum: "IGCSE", level: "IGCSE" }],
    curriculums: [{ curriculum: "IGCSE", programme: null, isPrimary: true }, { curriculum: "IB", programme: null }],
    place: { country: ["India", "IN"], state: "Madhya Pradesh", city: "Vidisha", tz: "Asia/Kolkata", area: "All over Vidisha" }, modes: ["online"],
    faqs: [
      { question: "What do you teach?", answer: "Accounting for IGCSE, IB, CBSE and ICSE students." },
      { question: "How much experience do you have?", answer: "11 years, and a PhD from Barkatullah University." },
      { question: "What are your fees?", answer: "₹700 to ₹1,000 per hour." },
    ],
  },
  {
    app: "cmxqk4bm20c17qmflxo298via", slug: "olayemi-john-olayiwola-online-igcse-biology-maths-tutor",
    name: "Olayemi John Olayiwola", email: "johnnykeig@gmail.com", phone: "+234 7030494094",
    headline: "Online IGCSE Biology and Maths Tutor | 15 Years",
    bio: "Olayemi John Olayiwola is an online Biology and Mathematics tutor with 15 years of experience and a B.Sc. in Biochemistry, teaching Cambridge and Edexcel IGCSE, Grades 9 to 12.",
    about: [
      "Olayemi John Olayiwola is an online tutor based in Misratah, Libya, with 15 years of experience and a B.Sc. in Biochemistry from the University of Ilorin. Olayemi teaches Biology and Mathematics for Grades 9 to 12 on the Cambridge and Pearson Edexcel IGCSE syllabuses.",
      "Lessons are one-to-one and online, at times arranged with each student.",
    ],
    // The form says "1850" with no currency, so no rate is shown until it is confirmed.
    exp: 15, rate: 18, currency: "USD", // owner set $18 on 23 Dec (form said "1850", no currency)
    education: "B.Sc. Biochemistry, University of Ilorin", methodology: ONLINE, availability: "Scheduled on request", languages: ["English"],
    tags: ["IGCSE Biology tutor", "IGCSE Maths tutor", "Online Biology tutor", "Online Maths tutor"],
    quals: [{ title: "B.Sc. Biochemistry", description: "University of Ilorin." }, { title: "15 Years of Experience", description: "Biology and Mathematics, Grades 9 to 12." }],
    countries: ["ly"],
    subjects: [{ name: "Biology", curriculum: "IGCSE", level: "Grades 9 to 12" }, { name: "Mathematics", curriculum: "IGCSE", level: "Grades 9 to 12" }],
    curriculums: [{ curriculum: "IGCSE", programme: null, isPrimary: true }],
    place: { country: ["Libya", "LY"], state: "Misratah", city: "Misratah", tz: "Africa/Tripoli", area: "All over Misratah" }, modes: ["online"],
    faqs: [
      { question: "What do you teach?", answer: "Biology and Mathematics for Grades 9 to 12, Cambridge and Pearson Edexcel IGCSE." },
      { question: "How much experience do you have?", answer: "15 years." },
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
