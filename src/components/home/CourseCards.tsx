import Link from "next/link";
import { ArrowRight, BookOpen, Briefcase, FlaskConical, Languages, Palette, Variable } from "lucide-react";

/**
 * Subject-group entry points, matching the Courses menu in the header so the same
 * five groups are reachable from the navigation and from the page itself.
 * Slugs must stay in sync with COURSE_GROUPS in components/layout/Header.tsx.
 */
const COURSE_CARDS = [
  {
    slug: "mathematics",
    title: "IB Mathematics",
    icon: Variable,
    description:
      "IB Maths tutoring for both DP routes: Analysis and Approaches (AA) for proof, calculus and abstract technique, and Applications and Interpretation (AI) for statistics, modelling and real-world data. Tutors are matched to the exact course and level a student is entered for — AA HL is not AI SL — and cover paper technique, GDC and calculator strategy, and Mathematics Internal Assessment exploration topics from first idea to final draft.",
    tags: ["Math AA HL/SL", "Math AI HL/SL", "Maths IA", "Calculator strategy"],
  },
  {
    slug: "sciences",
    title: "IB Sciences",
    icon: FlaskConical,
    description:
      "Physics, Chemistry, Biology, Computer Science and Design Technology at Higher and Standard Level. Sessions work through core and HL-only content, the option topics your school has chosen, and the data-based questions that dominate Paper 1, 2 and 3 — plus IB Science Internal Assessment design, variable control, uncertainty handling and practical write-ups against the actual marking criteria.",
    tags: ["Physics", "Chemistry", "Biology", "Science IA"],
  },
  {
    slug: "individuals-and-societies",
    title: "IB Individuals & Societies",
    icon: Briefcase,
    description:
      "Economics, Business Management, History, Psychology, Geography and Philosophy tutoring built around how these papers are actually marked. Students practise command terms such as evaluate, examine and to what extent, structure 15- and 25-mark extended responses, and get step-by-step guidance on the Economics commentary, Business research project and History IA.",
    tags: ["Economics", "Business Management", "History", "Psychology"],
  },
  {
    slug: "english",
    title: "IB English",
    icon: BookOpen,
    description:
      "English A Literature and English A Language and Literature at HL and SL. Tutoring covers Paper 1 guided textual analysis of unseen passages, Paper 2 comparative essay planning, the Individual Oral with its global issue and extracts, the HL Essay, and the learner portfolio work that feeds all of it.",
    tags: ["Lang & Lit", "Paper 1 analysis", "Individual Oral", "HL Essay"],
  },
  {
    slug: "language",
    title: "IB Language",
    icon: Languages,
    description:
      "Language B and ab initio tutoring in French, Spanish, German and Hindi. Sessions build vocabulary and grammar around the five prescribed themes, drill the text types examiners expect in Paper 2 writing, and rehearse the individual oral assessment so students speak with structure and confidence rather than memorised script.",
    tags: ["Language B", "ab initio", "Oral assessment", "Text types"],
  },
  {
    slug: "arts",
    title: "IB Arts",
    icon: Palette,
    description:
      "Group 6 tutoring in Visual Arts, Music, Theatre, Dance and Film at HL and SL — the most coursework-heavy subjects in the Diploma. Support covers the art-making inquiries portfolio, exhibition and curatorial rationale, music performance and composition portfolios, theatre notebooks, the world dance investigation and the film comparative study, matched to the guide version the school is sitting.",
    tags: ["Visual Arts", "Music", "Theatre", "Dance", "Film"],
  },
];
export function CourseCards() {
  return (
    <section className="bg-background py-14 md:py-20" id="courses">
      <div className="mk-container relative">
        <div className="mb-10 max-w-3xl">
          <p className="mk-eyebrow">IB courses</p>
          <h2 className="mk-title mt-4">Explore IB subject tutoring</h2>
          <p className="mk-intro mt-4">
            Every IB subject group we tutor, with the exact courses, levels and assessment components
            — papers, internal assessments and orals — that tutors are matched against before a
            session is booked.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
          {COURSE_CARDS.map(({ slug, title, icon: Icon, description, tags }) => (
            <Link
              key={slug}
              href={`/courses/ib/${slug}/`}
              prefetch={false}
              className="mk-card mk-card-hover group flex flex-col p-6 md:p-7"
            >
              <div className="mb-4 flex items-center gap-3.5">
                <span className="mk-icon">
                  <Icon className="size-[18px]" />
                </span>
                <h3 className="text-lg font-bold leading-tight tracking-[-0.01em] text-foreground">{title}</h3>
              </div>

              <p className="mb-5 text-sm leading-relaxed text-muted-foreground">{description}</p>

              <div className="mb-6 flex flex-wrap gap-1.5">
                {tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-md border border-border/80 bg-background px-2.5 py-1 text-[12px] font-semibold text-foreground/70"
                  >
                    {tag}
                  </span>
                ))}
              </div>

              <span className="mt-auto inline-flex items-center gap-2 border-t border-border/70 pt-5 text-sm font-bold text-primary">
                Explore {title.replace("IB ", "")} tutoring
                <ArrowRight className="size-4 transition-transform duration-200 group-hover:translate-x-1" />
              </span>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}
