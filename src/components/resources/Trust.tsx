import Link from "next/link";
import { ArrowRight } from "lucide-react";

/**
 * Why a family can trust the questions, in facts that hold for every product:
 * who writes them, what every question carries, and
 * what we do not claim. Keep it to things that can be shown to be true: no
 * reviews, results, authorship or endorsement we cannot back.
 */
export function Trust({ id, questions = 0, programme = "both" }: { id: string; /** Live questions, when the page speaks for the whole range. */ questions?: number; programme?: "dp" | "myp" | "both" }) {
  const placed = {
    dp: "Each question sits under its syllabus topic, so practice follows the course taught at school.",
    myp: "Each question sits under its syllabus topic, and each part is tagged to a criterion, A to D.",
    both: "Each question sits under its syllabus topic. In MYP, each part is also tagged to a criterion, A to D.",
  }[programme];
  const facts = [
    { t: "Original questions", d: "Written new by our team in the style of the real exam, never copied from past papers. You have not seen them before, so your score tells you something." },
    {
      t: "A worked solution for every part",
      d: questions > 0 ? `All ${questions.toLocaleString("en")} questions have one, so a wrong answer always ends with how to do it.` : "Not only the final answer: every part of every question shows how to do it.",
    },
    { t: "Reviewed by IBGram tutors", d: "Our tutors have gone through the courses on the site, and we have made changes on their advice. Every question also gets a separate check before it goes live." },
    { t: "Built on the syllabus", d: placed },
    { t: "Something looks wrong? Tell us", d: "Under every marked question there is a button to report it. It goes straight to our team." },
    { t: "What we do not claim", d: "We are not affiliated with or endorsed by the IB, and we never promise a grade." },
  ];
  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.4fr)] lg:gap-16">
      <div>
        <h2 id={id} className="text-[clamp(1.75rem,1.2rem+1.7vw,2.6rem)] font-extrabold leading-[1.08] tracking-[-0.035em] text-foreground text-balance">
          Why families can trust these questions
        </h2>
        <p className="mt-4 text-[16px] leading-relaxed text-muted-foreground">
          Written by the IBGram team and reviewed by IBGram tutors. IBGram is an IB and IGCSE tutoring platform based in Gurugram, India, so when a
          topic will not stick, you can find a tutor for it on the same site.
        </p>
        <ul className="no-accent-cycle mt-5 grid gap-2.5 text-[15px] font-bold">
          {[
            { href: "/about-us/", label: "About IBGram" },
            { href: "/tutors/", label: "IB and IGCSE tutors on IBGram" },
          ].map((link) => (
            <li key={link.href}>
              <Link href={link.href} className="group inline-flex items-center gap-1.5 text-primary underline-offset-4 hover:underline">
                {link.label} <ArrowRight aria-hidden className="size-4 transition-transform group-hover:translate-x-0.5" />
              </Link>
            </li>
          ))}
        </ul>
      </div>
      <dl className="grid gap-x-10 gap-y-7 sm:grid-cols-2">
        {facts.map((fact) => (
          <div key={fact.t}>
            <dt className="text-[16px] font-bold text-foreground">{fact.t}</dt>
            <dd className="mt-1.5 text-[14px] leading-relaxed text-muted-foreground">{fact.d}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
