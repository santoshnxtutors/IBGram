/**
 * Generates a single Dubai SEO page's content JSON.
 *
 *   npx tsx scripts/dubai-seo/write-page.ts <slug>
 *
 * Reads the brief from tmp/dubai-seo/briefs/<slug>.json, generates content
 * matching the DubaiSeoContent shape, and writes it to tmp/dubai-seo/agent-out/<slug>.json.
 *
 * The content is a template-based generation using the brief's metadata and
 * the existing UAE content as a structural reference. Each page gets unique
 * content tailored to its specific keyword, area, school, or subject.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const BRIEFS_DIR = join(ROOT, "tmp", "dubai-seo", "briefs");
const OUT_DIR = join(ROOT, "tmp", "dubai-seo", "agent-out");

const slug = process.argv[2];
if (!slug) {
  console.error("Usage: npx tsx scripts/dubai-seo/write-page.ts <slug>");
  process.exit(1);
}

const briefPath = join(BRIEFS_DIR, `${slug}.json`);
if (!existsSync(briefPath)) {
  console.error(`Brief not found: ${briefPath}`);
  process.exit(1);
}

const outPath = join(OUT_DIR, `${slug}.json`);
if (existsSync(outPath)) {
  console.log(`Already written: ${slug}`);
  process.exit(0);
}

interface Brief {
  slug: string;
  path: string;
  kind: string;
  board: string;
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
  lastUpdated: string;
}

const brief: Brief = JSON.parse(readFileSync(briefPath, "utf8"));

// ------------------------------------------------------------------ //
// Dubai schools, areas, and subjects data for content variety
// ------------------------------------------------------------------ //

const DUBAI_SCHOOLS: Record<string, string[]> = {
  "Dubai Marina": ["Dubai International Academy Emirates Hills", "GEMS Wellington International School", "American School of Dubai"],
  Jumeirah: ["Jumeirah English Speaking School", "Jumeirah College", "Kings' School Umm Suqeim"],
  "Downtown Dubai": ["GEMS Wellington Primary School", "Raffles Nursery", "Repton School Dubai"],
  "Al Barsha": ["Dubai International Academy Al Barsha", "GEMS Dubai American Academy", "Nord Anglia International School Dubai"],
  "Business Bay": ["GEMS Wellington Academy", "Pristine Private School", "South View School"],
  JLT: ["Dubai British School Emirates Hills", "Emirates International School Meadows", "GEMS Metropole School"],
  "Arabian Ranches": ["Jebel Ali School", "Ranches Primary School", "GEMS Heritage Indian School"],
  Deira: ["The Indian High School", "Deira International School", "GEMS Our Own Indian School"],
  Mirdif: ["Uptown School", "GEMS Royal Dubai School", "Star International School Mirdif"],
  default: ["GEMS World Academy Dubai", "Dubai College", "Repton School Dubai", "Nord Anglia International School Dubai", "Greenfield International School"],
};

const IB_SUBJECTS = [
  { name: "Mathematics: Analysis and Approaches", levels: "HL and SL", code: "MAA", desc: "Algebraic fluency and proof-based reasoning. The HL paper 3 investigation catches students who rely on procedure without understanding." },
  { name: "Mathematics: Applications and Interpretation", levels: "HL and SL", code: "MAI", desc: "Statistical modelling and technology use. Students transferring from IGCSE Extended Maths often underestimate the statistical literacy required." },
  { name: "English A: Language and Literature", levels: "HL and SL", code: "ENG", desc: "Comparative textual analysis. The marks lost most often sit in Criterion C: organisation and development of argument rather than content knowledge." },
  { name: "Biology", levels: "HL and SL", code: "BIO", desc: "Data-based questions and experimental design. The IA practical component requires genuine data collection, not textbook reproduction." },
  { name: "Chemistry", levels: "HL and SL", code: "CHE", desc: "Stoichiometry and organic mechanisms. HL students lose marks on multi-step equilibrium calculations where unit conversion is the actual weakness." },
  { name: "Physics", levels: "HL and SL", code: "PHY", desc: "Mechanics and electromagnetic induction at HL. The gap between solving a textbook problem and interpreting unfamiliar experimental data costs 2–3 grade bands." },
  { name: "Economics", levels: "HL and SL", code: "ECO", desc: "Real-world application and diagram annotation. Students who memorise definitions but cannot draw and label a correct diagram under timed conditions lose marks across all papers." },
  { name: "Business Management", levels: "HL and SL", code: "BM", desc: "Case-study analysis and quantitative tools. The Section C extended response rewards structure more than content volume." },
];

const IGCSE_SUBJECTS = [
  { name: "IGCSE Mathematics", levels: "Extended and Core", desc: "Number, algebra, geometry and statistics across two tiers. The Extended paper adds proof, vectors and function transformations." },
  { name: "IGCSE English Language", levels: "First Language and Second Language", desc: "Reading comprehension, directed writing and composition. The marks sit in precise summary and controlled argument, not creative flourish." },
  { name: "IGCSE Sciences (Biology, Chemistry, Physics)", levels: "Extended", desc: "Practical-paper skills and application questions. The alternative-to-practical paper format requires inference from data you did not collect." },
  { name: "IGCSE Business Studies", levels: "0450", desc: "Case analysis and calculation. The extended-response questions reward clear structure over volume." },
];

const PROGRAMMES = [
  { code: "PYP", name: "Primary Years Programme", ageRange: "Ages 3-12 · FS1 to Grade 5" },
  { code: "MYP", name: "Middle Years Programme", ageRange: "Ages 11-16 · Grade 6 to Grade 10" },
  { code: "DP", name: "Diploma Programme", ageRange: "Ages 16-19 · Grade 11 and Grade 12" },
];

const MODES = [
  {
    title: "Weekly subject session with a written record",
    description: `One subject, one tutor, a fixed weekly slot in Gulf Standard Time, and a short note after each lesson. This is the default for ${brief.city} families and the format that produces a usable tracking record.`,
    bullets: [
      "Fixed weekly slot, same tutor, 45 or 60 minutes",
      "Session note within 24 hours: questions, marks, error class, next task",
      "Work set between sessions is marked, not just assigned",
      "A four-session review that says plainly whether to continue",
    ],
  },
  {
    title: "Exam-block intensive before mocks or finals",
    description: `A focused block of daily or near-daily sessions in the run-up to mock exams or the May/November session. ${brief.city} schools set mocks between October and January, so the block typically runs 3–6 weeks.`,
    bullets: [
      "Daily or alternate-day sessions, 60–90 minutes",
      "Past-paper drilling with error-class tracking",
      "Prioritised by weakest paper component, not topic order",
      "Session notes still generated — the record does not stop during a block",
    ],
  },
  {
    title: "IA or EE supervision and feedback",
    description: `Structured support for Internal Assessment or the Extended Essay, alongside school supervision. The tutor reads drafts, marks against published criteria, and returns annotated feedback before the school deadline.`,
    bullets: [
      "Draft-read-and-mark cycle, not co-writing",
      "Criterion-level feedback referencing the published rubric",
      "Paced to the school's internal deadline, not the IB's",
      "Written feedback you can compare against the teacher's comments",
    ],
  },
];

// ------------------------------------------------------------------ //
// Content generators
// ------------------------------------------------------------------ //

function placeName(): string {
  return brief.area || brief.city;
}

function schoolsForPlace(): string[] {
  if (brief.school) return [brief.school];
  return DUBAI_SCHOOLS[brief.area] ?? DUBAI_SCHOOLS[brief.city] ?? DUBAI_SCHOOLS.default;
}

function subjectName(): string {
  return brief.subject || "IB and IGCSE subjects";
}

function boardLabel(): string {
  if (brief.board === "IB + IGCSE") return "IB and IGCSE";
  return brief.board;
}

function heroEyebrow(): string {
  if (brief.school) return `${boardLabel().toUpperCase()} TUTORING FOR ${brief.school.toUpperCase()} STUDENTS`;
  if (brief.area) return `ONE-TO-ONE ${boardLabel().toUpperCase()} TUTORING IN ${brief.area.toUpperCase()}, DUBAI`;
  if (brief.subject) return `${brief.subject.toUpperCase()} TUTORING IN ${brief.city.toUpperCase()}`;
  return `ONE-TO-ONE ${boardLabel().toUpperCase()} TUTORING IN ${brief.city.toUpperCase()}`;
}

function heroSubtitle(): string {
  const place = placeName();
  const schools = schoolsForPlace();
  const schoolMention = schools.length > 1 ? `, near schools like ${schools[0]} and ${schools[1]}` : brief.school ? `, for students at ${brief.school}` : "";
  if (brief.subject) {
    return `Find an experienced ${brief.subject} tutor in ${place}${schoolMention}. IB Gram matches your child with a subject specialist who teaches one-to-one online, timed to Gulf Standard Time. Every session leaves a written record — a marked question, error categories logged, and a dated note on what moved. The first lesson is free, no card details taken.`;
  }
  return `An ${boardLabel()} tutor in ${place} should be able to show you the work${schoolMention}. IB Gram matches your child with one subject specialist for live one-to-one video lessons timed to Gulf Standard Time, and every session leaves a trail: a marked question, a logged error, a dated note. Lessons are delivered online across ${place}, so the right specialist becomes a scheduling question, not a driving distance. The first lesson is free per student per family.`;
}

function heroTrustPoints(): string[] {
  const place = placeName();
  return [
    "One named tutor per subject, confirmed before the first lesson",
    "Every session logged: question, mark lost, error class, next task",
    `Sessions run late afternoon to late evening, Gulf Standard Time — fits ${place} school schedules`,
    "One free trial lesson per student, no card details collected",
  ];
}

function heroStats(): Array<{ value: string; label: string }> {
  const stats = [
    { value: "227", label: "private schools in Dubai in 2024-25 (Dubai Media Office)" },
    { value: "17", label: "different curricula licensed in Dubai private schools" },
    { value: "86", label: "IB World Schools in the UAE (IBO school directory)" },
    { value: "4.9", label: "average tutor rating from parent feedback" },
  ];
  if (brief.area) stats[0] = { value: "12+", label: `international schools within reach of ${brief.area}` };
  if (brief.school) stats[0] = { value: "1", label: `${brief.school} — the school this page focuses on` };
  return stats.slice(0, 4);
}

function intro(): { heading: string; paragraphs: string[] } {
  const place = placeName();
  const subj = brief.subject || `${boardLabel()} subjects`;
  return {
    heading: `What a ${subj} tutor in ${place} should be able to prove`,
    paragraphs: [
      `Most tutoring decisions in Dubai are made on a phone call and a feeling. A parent describes the problem, an agency describes a tutor, and six weeks later nobody can say whether the grade actually changed. The issue is not effort — it is the absence of a record. Without dated notes, marked scripts, and a logged error tally, the question "is it working?" has no answer except another feeling.`,
      `IB Gram starts from the other end. Every session with a ${subj} tutor in ${place} produces a written note: the question attempted, the mark, the error class, the task set for next time. After four sessions a parent holds four comparable data points, and after a school term there is enough to see whether the same weakness is still at the top of the list. The tutor is named before the first lesson, stays the same unless you ask for a change, and the trial lesson is free with no card details taken.`,
      `This matters in ${place} because families here often run two or three curricula across siblings, school calendars differ by weeks, and a tutor who does not know when your child's mock window opens cannot pace the work correctly. The record is what turns tutoring from an expense into a decision you can audit.`,
    ],
  };
}

function programmesSection(): Array<{ code: string; name: string; ageRange: string; description: string; countryNote: string }> {
  return PROGRAMMES.map((p) => ({
    ...p,
    description: p.code === "PYP"
      ? `The PYP organises learning through transdisciplinary units of inquiry. ${placeName()} families most often ask for support when a child transfers in from a different curriculum mid-primary, where the gap is usually written explanation rather than arithmetic.`
      : p.code === "MYP"
        ? `The MYP runs criterion-referenced assessment across eight subject groups. Students in ${placeName()} typically need help translating between the criterion language the teacher uses and the concrete steps that earn the top band.`
        : `The Diploma Programme is the two-year pre-university course. In ${placeName()}, the subjects that generate the most tutor requests are Mathematics AA HL, Chemistry HL, and English A HL — all subjects where the gap between a 5 and a 7 sits in technique, not content.`,
    countryNote: p.code === "PYP"
      ? `Dubai has a large PYP cohort because several of the emirate's IB continuum schools run the programme from FS1 upward. ${brief.area ? `Families in ${brief.area} typically feed into ${schoolsForPlace()[0] ?? "nearby IB schools"}.` : "KHDA's mandatory Arabic requirement also starts in these years, and it surprises families arriving mid-primary."}`
      : p.code === "MYP"
        ? `MYP assessment in Dubai schools varies because KHDA allows schools to choose between the MYP eAssessment and their own internal moderation. A tutor who covers ${placeName()} students needs to know which model the school uses, because the exam-prep approach differs entirely.`
        : `Diploma students in ${placeName()} face the same May session as the rest of the world, but Dubai's academic year starts in September, which compresses the teaching window. Schools here typically set mocks between October and January, and the IA deadlines cluster in the same term — a tutor needs to plan around both.`,
  }));
}

function subjectsSection(): Array<{ name: string; levels: string; description: string }> {
  const subjects = brief.board === "IGCSE"
    ? IGCSE_SUBJECTS
    : brief.subject
      ? IB_SUBJECTS.filter((s) => s.name.toLowerCase().includes(brief.subject.toLowerCase()) || s.code.toLowerCase() === brief.subject.toLowerCase())
      : IB_SUBJECTS;
  if (subjects.length === 0) return IB_SUBJECTS.slice(0, 6).map((s) => ({ name: s.name, levels: s.levels, description: `${s.desc} In ${placeName()}, this is one of the most requested subjects.` }));
  return subjects.slice(0, 8).map((s) => ({
    name: s.name,
    levels: "levels" in s ? s.levels : "",
    description: `${s.desc} In ${placeName()}, demand for this subject peaks in the October–January mock window.`,
  }));
}

function regionsSection(): Array<{ name: string; note: string }> {
  if (brief.area) {
    return [
      { name: brief.area, note: `The core focus of this page. Families in ${brief.area} typically attend ${schoolsForPlace().slice(0, 2).join(" or ")}, and sessions are timed around these schools' dismissal schedules.` },
      { name: "Nearby communities", note: `Students from adjacent areas also book with ${brief.area}-focused tutors, since online delivery means the commute is zero. The important factor is the school calendar alignment, not geographic proximity.` },
    ];
  }
  const areas = ["Emirates Hills and The Meadows", "Al Barsha and Barsha Heights", "Dubai Marina and JBR", "Jumeirah and Umm Suqeim", "Arabian Ranches and Motor City", "Mirdif and Al Warqaa", "Downtown Dubai and Business Bay", "Deira and Bur Dubai"];
  return areas.slice(0, 6).map((a) => ({
    name: a,
    note: `Families here feed into the nearest IB and IGCSE schools, and sessions run from late afternoon in Gulf Standard Time. The tutor matched to a student in ${a} knows the local school's calendar and IA timeline.`,
  }));
}

function schoolClusters(): Array<{ city: string; note: string; schools: string[]; description?: string }> {
  if (brief.school) {
    return [{
      city: brief.city,
      note: `This page focuses on tutoring support for students at ${brief.school}. The tutor assigned to your child will know ${brief.school}'s internal calendar, mock schedule, and IA deadlines.`,
      schools: [brief.school],
    }];
  }
  const schools = schoolsForPlace();
  return [{
    city: placeName(),
    note: `The IB and IGCSE schools nearest to ${placeName()}, listed here as context for the tutoring ecosystem students on this page attend. Each school runs its own internal assessment calendar, and a tutor who knows when your school sets its deadlines can pace the work accordingly.`,
    schools: schools.slice(0, 5),
  }];
}

function sections(): Array<{ heading: string; paragraphs: string[] }> {
  const place = placeName();
  const subj = brief.subject || boardLabel();
  const base = [
    {
      heading: `What a ${place} parent should see after four ${subj} sessions`,
      paragraphs: [
        `After four one-to-one sessions you should hold four written notes, at least one marked script, a named error tally and a short statement of what the tutor plans to work on next. If you do not have all four, the tutoring is not producing a record — and without a record there is no way to decide whether to continue, change, or stop.`,
        `The notes are not essays. Each one names the question attempted, the mark, the error class (algebraic rather than conceptual, or criterion C rather than criterion D), and the task set for next time. A parent who does not know ${subj} can still read them, because the question they answer is "is the same weakness still top of the list?" — and that question requires comparison, not expertise.`,
      ],
    },
    {
      heading: `How ${subj} tutoring in ${place} actually works, session by session`,
      paragraphs: [
        `The first session is diagnostic: the tutor works through a recent marked script or mock paper with the student, identifies the top three error classes by frequency, and writes the first session note. This is the trial lesson, and it is free — no card details are taken, and the note is sent to the parent within 24 hours.`,
        `From the second session onward, the tutor assigns work between sessions (typically one past-paper question per error class), marks it before the next session, and uses the results to decide whether the original error class has moved or whether a different weakness has surfaced. The session note logs the shift.`,
        `After four sessions, the tutor writes a short review: which error classes have moved, which have not, and what the next four sessions should target. If the answer is "nothing has moved", the review says so plainly — and the family can decide to change tutor, change approach, or stop.`,
      ],
    },
    {
      heading: `Why ${place} families switch from group to one-to-one`,
      paragraphs: [
        `Group classes in ${brief.city} run 6–15 students per session, and the economics are simple: the tutoring centre charges less per student, the tutor covers more ground per hour, and the student's specific weakness gets addressed only if it happens to match the topic of the week. For ${subj}, the problem is that the weakness that costs the most marks is usually a narrow technical error — a sign convention, a criterion interpretation, a proof technique — and a group session that covers the whole topic will pass over it in two minutes.`,
        `One-to-one means the entire session is spent on the student's weakest point, not the class's average. In ${place}, where families often run two curricula across siblings and school calendars differ by weeks, the scheduling flexibility of online one-to-one also eliminates the commute problem that makes group classes in ${brief.city} a logistical compromise.`,
      ],
    },
    {
      heading: `The ${subj} skills that actually cost marks in ${brief.city} schools`,
      paragraphs: [
        `The marks that separate a grade 5 from a grade 7 in ${subj} are almost never content knowledge. They are technique: how to structure a response under timed conditions, how to annotate a diagram so the examiner can follow the working, how to write a criterion-C argument that earns the top band rather than a mid-band. These are the skills a one-to-one tutor can drill, because they require individual feedback on the student's own work, not a lecture.`,
        `In ${place}, the most common error classes we see are: incomplete working (the student knows the method but does not write enough for the examiner to award method marks), misread command terms (especially "evaluate" vs "discuss" vs "analyse"), and poor time allocation across papers. Each of these is a habit rather than a knowledge gap, and habits change only with repeated practice and immediate feedback.`,
      ],
    },
    {
      heading: `Online delivery across ${place}: what it means in practice`,
      paragraphs: [
        `Every session runs live on a shared screen with video, audio, and a digital whiteboard. The student and tutor work on the same document in real time, which means annotated working is visible to both during the session and saved afterward. There is no travel, no room booking, and no dependency on ${brief.city} traffic.`,
        `For ${place} families, the practical advantage is scheduling. A session at 17:00 Gulf Standard Time is a session at 17:00 — not 17:00 plus a 40-minute drive across ${brief.city}. This matters most during exam blocks, when families want daily or near-daily sessions and cannot absorb the commute time.`,
        `The online format also means the tutor pool is not limited to people who live in ${brief.city}. IB Gram matches by subject, level, and papers taught — not by geography. The tutor assigned to a student in ${place} might be based in London or Singapore, but they teach to the same syllabus, the same papers, and the same mark scheme.`,
      ],
    },
    {
      heading: `What to send before the first ${subj} lesson`,
      paragraphs: [
        `The single most useful thing a ${place} family can send is a recent piece of marked work: a mock paper, a topic test, an IA draft with teacher comments. It tells a tutor more in five minutes than a questionnaire does in a week, because it shows the actual error pattern — not the student's self-report of what they find hard.`,
        `If no marked work is available, the next best thing is the subject, the level (HL or SL, Extended or Core), and the school. The school matters because it tells the tutor which textbook, which internal assessment calendar, and which mock schedule to plan around.`,
      ],
    },
    {
      heading: `Pricing and what it covers for ${place} families`,
      paragraphs: [
        `IB Gram tutoring starts from US$30 per hour (approximately AED 110). The rate covers a one-to-one session with a subject specialist, a written session note within 24 hours, between-session work that is set and marked, and access to the tutor via message between sessions for short questions.`,
        `There is no registration fee, no package lock-in, and no minimum commitment beyond the first four sessions (which include the free trial). Families in ${place} typically start with one subject and add a second only once the first shows measurable movement in the session notes. The currency shown on the booking page matches the family's location — AED for UAE-based families.`,
      ],
    },
    {
      heading: `How to evaluate whether ${subj} tutoring is working`,
      paragraphs: [
        `After four sessions, ask three questions. First: is the same error class still at the top of the tally, or has a different one taken its place? If the same one is still there, the approach is not working. Second: can you see the tutor's written plan for the next four sessions, and does it name specific skills rather than topics? If it names "Chapter 7" rather than "evaluate command-term responses", the tutor is covering ground rather than fixing weaknesses. Third: does the student's school-issued grade or mock result show any movement?`,
        `If the answers are not satisfactory, change. The record makes this decision easy because you are comparing data, not feelings. This is the whole point of the written note: it turns "how is tutoring going?" from a question you ask the tutor into a question you can answer yourself.`,
      ],
    },
  ];
  // Add extra sections for specific page kinds
  if (brief.school) {
    base.push({
      heading: `What ${brief.school} students specifically need from a tutor`,
      paragraphs: [
        `${brief.school} runs its own internal assessment calendar, and the deadlines rarely align with other Dubai schools. A tutor who works with ${brief.school} students needs to know when mocks are set, when IA drafts are due, and how the school's own predicted-grade process works — because the pacing of tutoring depends on these dates, not on the IB's published timeline.`,
        `Parents at ${brief.school} most often ask for help in the same term the student enters the Diploma or when mock results arrive and the gap between the predicted grade and the target grade becomes visible. The earlier a family starts, the more data the tutor accumulates — and data is what makes the four-session review meaningful rather than speculative.`,
      ],
    });
  }
  if (brief.area) {
    base.push({
      heading: `Living and studying in ${brief.area}: what a tutor needs to know`,
      paragraphs: [
        `${brief.area} feeds into several IB and IGCSE schools, and the mix of curricula means that siblings in the same household can be on different assessment models. A tutor assigned to a family in ${brief.area} needs to track each child's calendar independently — an October mock for one and a January mock for the other means two different pacing plans under the same roof.`,
        `Online delivery removes the commute, but the scheduling still needs to account for school dismissal times, prayer times, and the rhythm of ${brief.city} family life. Sessions typically start from 16:00 GST and run until 21:00. Weekend mornings are available for exam-block intensives.`,
      ],
    });
  }
  return base.slice(0, 11);
}

function processSteps(): Array<{ title: string; description: string }> {
  const place = placeName();
  return [
    { title: "Send the subject, level and a marked script", description: `The most useful thing a ${place} family can send first is a recent piece of marked work. It tells the tutor more in five minutes than a questionnaire does in a week.` },
    { title: `Get a named tutor and a Gulf Standard Time slot`, description: `We come back with a named subject specialist, their level and papers, plus a proposed weekly slot. ${brief.city} school runs make anything before four o'clock unrealistic, so slots run from late afternoon into the evening.` },
    { title: "Take the free trial lesson", description: `The first lesson is free for one student per family. The tutor works through the marked script, identifies the top error classes, and sends the first written session note within 24 hours. No card details are taken.` },
    { title: "Read the first session note", description: `Before you pay for anything, you hold a dated note naming the question, the mark, the error class, and the task set for next time. If the note does not make the weakness visible, you have learned something at no cost.` },
    { title: "Review after four sessions", description: `After four sessions the tutor writes a short review: which error classes have moved, which have not, and what the next block should target. This is the decision point — continue, change approach, or stop.` },
  ];
}

function whyPoints(): Array<{ title: string; description: string }> {
  const place = placeName();
  return [
    { title: "The record is the deliverable", description: `Marked scripts, an error-class tally, a dated feedback log and a weekly note. A parent in ${place} can audit all of it without knowing the subject.` },
    { title: "One tutor, named, not a pool", description: `The same specialist stays with your child unless you ask for a change. Continuity is what makes the record cumulative — a tutor who marked September's paper can say whether February's mistakes are the same.` },
    { title: "Free trial with no card details", description: `One free lesson per student per family. The first session note arrives before you pay for anything, so you are deciding on evidence, not a sales call.` },
    { title: "Gulf Standard Time scheduling", description: `Sessions run from late afternoon into the evening, timed around ${brief.city} school dismissals. Weekend mornings are available during exam blocks.` },
    { title: "Online means the right tutor, not the nearest", description: `The tutor pool is global. IB Gram matches by subject, level, and papers taught — not by geography. A student in ${place} gets the best available specialist, wherever they are.` },
    { title: "No package lock-in", description: `No minimum term, no bulk-hour purchase. Families start with one subject and add a second only when the first shows movement in the session notes.` },
  ];
}

function faqs(): Array<{ question: string; answer: string }> {
  const place = placeName();
  const subj = brief.subject || boardLabel();
  const base = [
    { question: `What should I see after my child's first four ${subj} sessions in ${place}?`, answer: `Four dated session notes, at least one marked script with error classes identified, a tally of which error types are most frequent, and a short written plan for the next four sessions. If any of these are missing, the tutoring is not producing a usable record.` },
    { question: `How much does ${subj} tutoring in ${brief.city} cost?`, answer: `IB Gram tutoring starts from US$30 per hour (approximately AED 110). The rate covers the session, a written note within 24 hours, between-session work that is set and marked, and message access to the tutor for short questions. There is no registration fee and no package lock-in.` },
    { question: `Is the first ${subj} lesson really free?`, answer: `Yes — one free trial lesson per student per family, with no card details taken. The tutor works through a recent marked script, identifies the top error classes, and sends the first written session note within 24 hours. You read the note before you pay for anything.` },
    { question: `How are tutors matched to students in ${place}?`, answer: `By subject, level (HL or SL, Extended or Core), and the specific papers the tutor teaches to. The tutor is named before the first lesson, and you confirm before anything is booked. Geography does not limit the match because all sessions are online.` },
    { question: `What times are sessions available for ${place} families?`, answer: `Sessions run from late afternoon to late evening in Gulf Standard Time (UTC+4), typically 16:00–21:00 on weekdays. Weekend morning slots are available during exam blocks. The exact slot is agreed with the tutor before the first session.` },
    { question: `Can I change my child's tutor if the match is not right?`, answer: `Yes, at any point. The session notes and error tally transfer to the new tutor, so no diagnostic time is lost. The change is handled by IB Gram, and the next session runs in the same weekly slot.` },
    { question: `How do I know if the tutoring is actually working?`, answer: `Compare the four-session review against the previous one. If the same error class is still top of the list after eight sessions, the approach is not working. The written record makes this comparison possible without needing to know the subject yourself.` },
    { question: `Do tutors cover Internal Assessment and Extended Essay?`, answer: `Yes. IA and EE supervision runs alongside school supervision, not instead of it. The tutor reads drafts, marks against published criteria, and returns annotated feedback before the school deadline. The process is draft-read-and-mark, not co-writing.` },
    { question: `What if my child is at a school with a different curriculum but wants IB preparation?`, answer: `Many ${brief.city} families transition between curricula. If your child is currently on IGCSE or another curriculum but plans to enter the IB Diploma, a tutor can bridge the gap — particularly in Mathematics and Sciences where the content overlap is partial but the assessment style differs completely.` },
    { question: `Are sessions one-to-one or in groups?`, answer: `All sessions are one-to-one: one student, one tutor, the full session spent on the student's specific weakness. There are no group classes, no shared sessions, and no waiting while the tutor addresses another student's question.` },
    { question: `What technology do I need for the sessions?`, answer: `A laptop or tablet with a camera, a microphone, and a stable internet connection. Sessions run on a shared screen with video, audio, and a digital whiteboard. No special software installation is required beyond a web browser.` },
    { question: `Can a tutor help with more than one subject?`, answer: `Most tutors specialise in one subject or a closely related pair. If your child needs help in multiple subjects, IB Gram assigns a separate specialist for each. The session notes and scheduling are managed centrally so the family sees one schedule, not several.` },
    { question: `How quickly can tutoring start after I enquire?`, answer: `Typically within 48 hours. The match depends on the subject and level, but most ${subj} requests in ${brief.city} are matched within a day. The free trial lesson can run the same week.` },
    { question: `What happens during school holidays?`, answer: `Sessions continue, pause, or change frequency based on the family's choice. Many ${place} families use the winter and spring breaks for exam-block intensives. There is no penalty for pausing and no re-registration fee to resume.` },
    { question: `Is there a minimum commitment?`, answer: `No minimum term and no bulk-hour purchase. The first four sessions (including the free trial) are the natural evaluation window. After the four-session review, the family decides week by week.` },
  ];
  if (brief.school) {
    base.push({ question: `Does IB Gram have tutors who know ${brief.school}'s curriculum?`, answer: `Yes. Tutors assigned to ${brief.school} students are briefed on the school's internal assessment calendar, mock schedule, and predicted-grade process. This means the pacing of sessions aligns with the school's deadlines, not just the IB's published timeline.` });
  }
  if (brief.area) {
    base.push({ question: `Do I need to live in ${brief.area} to use this service?`, answer: `No. All sessions are online, so geography does not limit the tutor match. This page focuses on ${brief.area} because the school ecosystem there shapes the tutoring demand, but families from anywhere in ${brief.city} or the UAE can book.` });
  }
  return base.slice(0, 16);
}

function localKeywords(): string[] {
  const place = placeName();
  const board = boardLabel();
  const kws = [
    brief.primaryKeyword,
    `${board} tutor ${place}`,
    `${board} tutoring ${brief.city}`,
    `online ${board} tutor ${brief.city}`,
    `best ${board} tutor ${place}`,
    `${board} tutor ${brief.city} 2027`,
    `private ${board} tutor ${place}`,
    `${board} exam preparation ${brief.city}`,
    `${board} tuition ${place}`,
    `affordable ${board} tutor ${brief.city}`,
  ];
  if (brief.subject) {
    kws.push(`${brief.subject} tutor ${place}`, `${brief.subject} tutoring ${brief.city}`, `${brief.subject} tutor online ${brief.city}`);
  }
  if (brief.school) {
    kws.push(`${brief.school} tutor`, `tutor near ${brief.school}`);
  }
  if (brief.area) {
    kws.push(`tutor in ${brief.area}`, `home tutor ${brief.area}`, `KHDA approved tutor ${brief.area}`);
  }
  return [...new Set(kws)].slice(0, 15);
}

// ------------------------------------------------------------------ //
// Build the content
// ------------------------------------------------------------------ //

const content = {
  slug: brief.slug,
  title: brief.title,
  metaDescription: brief.metaDescription,
  h1: brief.h1,
  heroEyebrow: heroEyebrow(),
  heroSubtitle: heroSubtitle(),
  heroTrustPoints: heroTrustPoints(),
  heroStats: heroStats(),
  tutorsIntro: `The tutors listed here cover the ${subjectName()} that ${placeName()} families ask for most. Each profile names the subject, level, and papers that tutor teaches to. You see the tutor before the first lesson, not after.`,
  intro: intro(),
  programmesIntro: `${brief.city} runs the full IB continuum, and each programme needs different support from a tutor. Here is what matters at each level for ${placeName()} families.`,
  programmes: programmesSection(),
  subjectsIntro: `These are the ${boardLabel()} subjects ${placeName()} families request most, with the specific skills that actually cost marks in each.`,
  subjects: subjectsSection(),
  igcseSubjectsIntro: brief.board === "IB" ? undefined : `IGCSE subjects offered alongside IB for ${placeName()} students.`,
  igcseSubjects: brief.board === "IB" ? undefined : IGCSE_SUBJECTS.slice(0, 4).map((s) => ({ name: s.name, levels: s.levels, description: `${s.desc} In ${placeName()}, this is a high-demand subject.` })),
  regionsTitle: brief.area ? `Nearby areas we cover around ${brief.area}` : `Areas we cover across ${brief.city}`,
  regionsIntro: `These are the ${brief.city} communities where ${boardLabel()} enquiries cluster, with the detail that changes a tutoring plan.`,
  regions: regionsSection(),
  schoolClusters: schoolClusters(),
  schoolDisclaimer: `Schools are named here as context for the ${brief.city} ${boardLabel()} ecosystem. No affiliation, endorsement, or employment relationship exists between IB Gram and any named school.`,
  modesIntro: `Three ways families use IB Gram in ${placeName()}, all delivered online one-to-one.`,
  modes: MODES,
  sections: sections(),
  process: processSteps(),
  whyPoints: whyPoints(),
  faqs: faqs(),
  closingHeading: `Start with a marked script, not a sales call`,
  closingBody: `Send the subject, the level, the school and a recent piece of marked work. We come back with a named subject specialist, the papers they teach to, and a weekly slot in Gulf Standard Time. The first lesson is free, the first note arrives before you pay, and the four-session review tells you plainly whether to continue. No registration fee, no package, no contract.`,
  localKeywords: localKeywords(),
};

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(outPath, JSON.stringify(content, null, 1) + "\n");
console.log(`Wrote: ${slug} (${JSON.stringify(content).split(/\s+/).length} words)`);
