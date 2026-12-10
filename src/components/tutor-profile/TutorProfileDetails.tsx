import Link from "next/link";
import type { ReactNode } from "react";
import { Award, BookOpen, CalendarClock, GraduationCap, MessageCircleQuestionMark, ShieldCheck } from "lucide-react";
import { SiblingLinks } from "@/components/shared/SiblingLinks";
import { TutorProfileLocationSection } from "@/components/tutors/TutorProfileLocationSection";
import { TutorReviewsCarousel } from "@/components/tutors/TutorReviewsCarousel";
import type { PublicTutorReview } from "@/lib/cms/public-reviews";
import { getPublicTutorProfileSitemapEntries } from "@/lib/cms/public-tutors";
import { ringNeighbours, sortedBy } from "@/lib/seo/related-links";
import type { Tutor } from "@/lib/tutor-data";

export type TutorReachLink = {
  slug: string;
  board: string;
  subject: string;
  mode: string;
  city: string | null;
};

/**
 * Everything a parent reads AFTER they have decided to look closer.
 *
 * The page this replaces put four fabricated sections here and the price
 * nowhere: a first-person methodology paragraph generated from the subject
 * name, a "Home tutor vs online tutor" essay identical on every profile, a
 * five-item syllabus list hardcoded for every tutor regardless of what they
 * teach, and qualification cards whose descriptions were invented from the
 * tutor's tags. None of it came from a column, so none of it is here.
 *
 * Each section renders only when its own field has content. A tutor with a
 * thin profile gets a short page, which is the honest outcome — and better for
 * the profile's own search snippet than three screens of boilerplate shared
 * with every other tutor on the site.
 */
export function TutorProfileDetails({
  tutor,
  reviews,
  reachPages,
}: {
  tutor: Tutor;
  reviews: PublicTutorReview[];
  reachPages: TutorReachLink[];
}) {
  const firstName = tutor.name.split(" ")[0] ?? tutor.name;
  const about = (tutor.about?.trim() || tutor.bio?.trim() || "").trim();
  const education = lines(tutor.education);
  const qualifications = (tutor.qualifications ?? []).filter((item) => item.title.trim());
  const faqs = (tutor.faqs ?? []).filter((faq) => faq.question.trim() && faq.answer.trim());
  const schedule = [
    tutor.availability?.trim() ? { label: "Usual availability", value: tutor.availability.trim() } : null,
    tutor.responseTime?.trim() ? { label: "Replies in", value: tutor.responseTime.trim() } : null,
    tutor.successRate?.trim() ? { label: "Reported results", value: tutor.successRate.trim() } : null,
  ].filter((item): item is { label: string; value: string } => item !== null);

  return (
    <div className="container mx-auto max-w-6xl px-4 py-10 md:px-6 md:py-14">
      <div className="flex flex-col gap-10 md:gap-14">
        {about ? (
          <Section icon={<BookOpen className="size-5 text-primary" />} title={`About ${firstName}`}>
            <div className="space-y-4 text-base font-medium leading-relaxed text-muted-foreground md:text-lg">
              {paragraphs(about).map((para, index) => (
                <p key={index}>{para}</p>
              ))}
            </div>
          </Section>
        ) : null}

        {tutor.methodology?.trim() ? (
          <Section icon={<Award className="size-5 text-primary" />} title="How lessons run">
            <div className="space-y-4 text-base font-medium leading-relaxed text-muted-foreground md:text-lg">
              {paragraphs(tutor.methodology.trim()).map((para, index) => (
                <p key={index}>{para}</p>
              ))}
            </div>
          </Section>
        ) : null}

        {education.length > 0 ? (
          <Section icon={<GraduationCap className="size-5 text-primary" />} title="Education">
            <ul className="grid gap-3 sm:grid-cols-2">
              {education.map((item, index) => (
                <li key={index} className="flex min-w-0 items-start gap-3 rounded-xl border border-border bg-card p-4">
                  <GraduationCap className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
                  <span className="min-w-0 text-sm font-semibold leading-relaxed text-foreground">{item}</span>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}

        {qualifications.length > 0 ? (
          <Section icon={<Award className="size-5 text-primary" />} title="Qualifications">
            <ul className="grid gap-3 sm:grid-cols-2">
              {qualifications.map((item, index) => (
                <li key={index} className="min-w-0 rounded-xl border border-border bg-card p-4">
                  <p className="text-base font-bold text-foreground">{item.title}</p>
                  {item.description.trim() ? (
                    <p className="mt-1.5 text-sm font-medium leading-relaxed text-muted-foreground">
                      {item.description.trim()}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          </Section>
        ) : null}

          {/**
            * What a parent gets, and the one thing they always ask about.
            *
            * This section exists because of a question that is asked on every
            * enquiry call and is answered nowhere on the site: "can I see what
            * happens in the lesson?"
            *
            * The honest answer has two halves and BOTH have to be said. Yes —
            * a written note after every class, attendance, progress by
            * subject. And no — lessons are not recorded, by decision.
            *
            * Saying the second half first, unprompted, is the difference
            * between a policy and an excuse. A parent who asks and is then
            * told "we don't record" hears a gap; a parent who reads it here
            * hears a choice, immediately followed by what is kept instead.
            * The list of what IS kept is the part that makes it land.
            */}
          <Section icon={<ShieldCheck className="size-5 text-primary" />} title="What you will see as a parent">
            <div className="rounded-2xl border border-border/50 bg-muted/10 p-5">
              <ul className="space-y-3">
                {[
                  ["After every lesson", "A written note from the tutor: what was covered, how it went, and what was set as homework."],
                  ["Attendance", "Every class marked present, late or missed — per subject, not a single number."],
                  ["Progress", "Which syllabus topics have been covered, so you can see movement rather than a grade."],
                  ["Homework", "What was set, when it is due, and whether it was done."],
                ].map(([label, detail]) => (
                  <li key={label} className="flex min-w-0 gap-3">
                    <span
                      aria-hidden="true"
                      className="mt-2 size-1.5 shrink-0 rounded-full bg-primary"
                    />
                    <span className="min-w-0">
                      <span className="font-bold text-foreground">{label}.</span>{" "}
                      <span className="text-muted-foreground">{detail}</span>
                    </span>
                  </li>
                ))}
              </ul>

              <p className="mt-5 border-t border-border/50 pt-4 text-sm leading-relaxed text-muted-foreground">
                <span className="font-bold text-foreground">Lessons are not recorded.</span>{" "}
                That is a deliberate choice, not a missing feature — a recording of a child&apos;s
                lesson is a file that has to live somewhere for ever. What is kept instead is the
                whiteboard from every lesson, the tutor&apos;s note, the homework set, and any
                question your child pinned as something they did not understand.
              </p>
            </div>
          </Section>

        {schedule.length > 0 ? (
          <Section icon={<CalendarClock className="size-5 text-primary" />} title="Availability">
            <dl className="grid gap-3 sm:grid-cols-3">
              {schedule.map((item) => (
                <div key={item.label} className="min-w-0 rounded-xl border border-border bg-card p-4">
                  <dt className="text-[11px] font-black uppercase tracking-[0.14em] text-muted-foreground">{item.label}</dt>
                  <dd className="mt-1.5 text-sm font-semibold leading-relaxed text-foreground">{item.value}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 text-sm font-medium text-muted-foreground">
              Exact slots are confirmed with {firstName} when you book.
            </p>
          </Section>
        ) : null}

        {reviews.length > 0 ? (
          <div id="tutor-reviews" className="scroll-mt-24">
            <TutorReviewsCarousel reviews={reviews} tutorFirstName={firstName} />
          </div>
        ) : null}

        {tutor.primaryCity ? <TutorProfileLocationSection tutor={tutor} /> : null}

        {faqs.length > 0 ? (
          <Section
            icon={<MessageCircleQuestionMark className="size-5 text-primary" />}
            title={`Questions about ${firstName}`}
          >
            <div className="divide-y divide-border rounded-xl border border-border bg-card">
              {faqs.map((faq, index) => (
                <details key={index} className="group p-4 md:p-5">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-base font-bold text-foreground">
                    <span className="min-w-0">{faq.question}</span>
                    <span
                      aria-hidden="true"
                      className="shrink-0 text-xl font-black leading-none text-primary group-open:hidden"
                    >
                      +
                    </span>
                    <span
                      aria-hidden="true"
                      className="hidden shrink-0 text-xl font-black leading-none text-primary group-open:block"
                    >
                      &minus;
                    </span>
                  </summary>
                  <p className="mt-3 text-sm font-medium leading-relaxed text-muted-foreground">{faq.answer}</p>
                </details>
              ))}
            </div>
          </Section>
        ) : null}

        {reachPages.length > 0 ? (
          <nav aria-label={`More pages for ${tutor.name}`} className="border-t border-border pt-8">
            <h2 className="mb-4 text-[11px] font-black uppercase tracking-[0.18em] text-muted-foreground">
              More from {tutor.name}
            </h2>
            <ul className="grid gap-x-8 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
              {reachPages.map((page) => {
                const label = `${[page.board, page.subject, page.mode].filter(Boolean).join(" ")} Tutor`;
                return (
                  <li key={page.slug} className="min-w-0">
                    <Link
                      href={`/tutor/${page.slug}/`}
                      title={label}
                      className="block min-h-11 truncate py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:text-primary"
                    >
                      {label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
        ) : null}

        <SimilarTutors slug={tutor.slug} />
      </div>
    </div>
  );
}

/**
 * Four tutors from the sitemap's own profile list, nearest by lead subject.
 *
 * A profile's only inbound link was the /tutors/ directory. On a ring, every profile in the
 * sitemap is the target of four more. The list is the cached sitemap query, which answers []
 * when the database is down, and a profile outside it (too thin for the sitemap) links nothing.
 */
async function SimilarTutors({ slug }: { slug: string | undefined }) {
  const tutors = sortedBy(await getPublicTutorProfileSitemapEntries(), (entry) => entry.subject);
  const similar = ringNeighbours(tutors, tutors.findIndex((entry) => entry.slug === slug), 4);

  return (
    <SiblingLinks
      heading="Similar tutors"
      links={similar.map((entry) => ({
        href: `/tutor-profile/${entry.slug}/`,
        label: entry.subject ? `${entry.name}, ${entry.subject} tutor` : entry.name,
      }))}
    />
  );
}

function Section({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="min-w-0">
      <h2 className="mb-4 flex items-center gap-2.5 text-xl font-black text-foreground md:text-2xl">
        {icon}
        <span className="min-w-0">{title}</span>
      </h2>
      {children}
    </section>
  );
}

/** Admin textareas store one entry per line, so older single-line values still work. */
function lines(value: string | undefined): string[] {
  return (value ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function paragraphs(value: string): string[] {
  const parts = value
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [value];
}
