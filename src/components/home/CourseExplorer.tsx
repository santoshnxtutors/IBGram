import Link from "next/link";
import { Baby, Blocks, GraduationCap, Briefcase, ArrowRight } from "lucide-react";

const PROGRAMS = [
  {
    id: "pyp",
    title: "IB PYP Tutoring",
    subtitle: "Primary Years Programme",
    age: "Ages 3-12",
    icon: Baby,
    description:
      "One-to-one IB PYP tutoring for the Primary Years Programme, where learning runs through transdisciplinary units of inquiry rather than separate subjects. Tutors strengthen early reading, phonics, writing and numeracy, help students research and present their unit work, and guide the PYP Exhibition in Grade 5 from question to final presentation — all while building the IB learner profile attributes and the independent work habits the MYP will expect.",
    highlights: ["Units of inquiry", "PYP Exhibition", "Reading & numeracy", "Learner profile"],
  },
  {
    id: "myp",
    title: "IB MYP Tutoring",
    subtitle: "Middle Years Programme",
    age: "Ages 11-16",
    icon: Blocks,
    description:
      "IB MYP tutoring across all eight subject groups — Maths, Sciences, Individuals and Societies, Language and Literature, Language Acquisition, Arts, Design and Physical and Health Education. Sessions decode the criterion A-D rubrics so students know exactly what moves a 4 to a 7, build the investigation and reflection skills the MYP Personal Project demands, prepare for MYP eAssessments and on-screen exams, and make the DP or IGCSE subject choice at the end of MYP 5 a considered one.",
    highlights: ["Criteria A-D", "Personal Project", "eAssessment prep", "DP/IGCSE choices"],
  },
  {
    id: "dp",
    title: "IB DP Tutoring",
    subtitle: "Diploma Programme",
    age: "Ages 16-19",
    icon: GraduationCap,
    description:
      "IB Diploma Programme tutoring at Higher and Standard Level across Maths AA and AI, Physics, Chemistry, Biology, Economics, Business Management, Psychology, History and English A. Tutors teach the syllabus content, then drill the paper technique and command terms each exam actually rewards, and mentor every piece of coursework — subject Internal Assessments, the 4,000-word Extended Essay, TOK exhibition and essay, and CAS planning — with structured past-paper practice through to the May and November sessions.",
    highlights: ["HL & SL subjects", "Internal Assessments", "Extended Essay & TOK", "Past papers"],
  },
  {
    id: "cp",
    title: "IB CP Tutoring",
    subtitle: "Career-related Programme",
    age: "Ages 16-19",
    icon: Briefcase,
    description:
      "IB CP tutoring for Career-related Programme students carrying DP subjects alongside a career-related study pathway. Tutors support the two or more DP courses at HL or SL, guide the Reflective Project through its ethical dilemma, research and referencing, and back the CP core — Personal and Professional Skills, service learning and language development — with realistic scheduling around placement and portfolio deadlines.",
    highlights: ["DP course support", "Reflective Project", "PPS core", "Deadline planning"],
  },
];

export function CourseExplorer() {
  return (
    <section className="overflow-hidden bg-background pb-8 pt-14 md:pt-20" id="curriculum">
      <div className="mk-container relative">
        <div className="mb-10 max-w-3xl">
          <p className="mk-eyebrow">Curriculum navigator</p>
          <h2 className="mk-title mt-4">IB tutoring for every IB programme</h2>
          <p className="mk-intro mt-4">
            The International Baccalaureate runs as four connected programmes, and each one is assessed
            differently — PYP through units of inquiry, MYP against criteria A-D, DP through Internal
            Assessments and final exams, CP through the Reflective Project. Pick the programme your child is
            in to see how our IB tutors teach it, which subjects we cover at Standard and Higher Level, and
            what the coursework actually asks for.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {PROGRAMS.map((program, i) => (
            <Link
              href={`/programmes/${program.id}`}
              key={program.id}
              className="mk-card mk-card-hover group relative flex flex-col overflow-hidden p-6 md:p-8"
            >
              <span aria-hidden className="absolute inset-x-0 top-0 h-[3px] origin-left scale-x-0 bg-gradient-to-r from-primary to-secondary transition-transform duration-300 group-hover:scale-x-100" />
              <div className="mb-5 flex items-start justify-between gap-3">
                <div className="flex items-center gap-3.5">
                  <span className="mk-icon size-11">
                    <program.icon className="size-5" />
                  </span>
                  <div>
                    <h3 className="text-lg font-bold leading-tight tracking-[-0.01em] text-foreground md:text-xl">
                      {program.title}
                    </h3>
                    <p className="mt-0.5 text-[12px] font-medium text-muted-foreground">{program.subtitle}</p>
                  </div>
                </div>
                <span className="flex flex-col items-end gap-1">
                  <span className="font-mono text-[11px] text-muted-foreground/60">0{i + 1}</span>
                  <span className="whitespace-nowrap rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-semibold text-foreground/70">
                    {program.age}
                  </span>
                </span>
              </div>

              <p className="mb-6 text-sm leading-relaxed text-muted-foreground">{program.description}</p>

              <div className="mb-6 flex flex-wrap gap-1.5">
                {program.highlights.map((item) => (
                  <span
                    key={item}
                    className="rounded-md border border-border/80 bg-background px-2.5 py-1 text-[12px] font-semibold text-foreground/70"
                  >
                    {item}
                  </span>
                ))}
              </div>

              <span className="mt-auto inline-flex items-center gap-2 border-t border-border/70 pt-5 text-sm font-bold text-primary">
                Explore {program.id.toUpperCase()} tutoring
                <ArrowRight className="size-4 transition-transform duration-200 group-hover:translate-x-1" />
              </span>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}
