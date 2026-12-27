import Link from "next/link";
import { ArrowRight, Atom, BookOpen, BookOpenCheck, Bookmark, ChevronDown, Dna, FlaskConical, Layers3, Sigma, Timer, type LucideIcon } from "lucide-react";

import { MetricRail, Timestamp, studentButton, type Metric } from "@/components/student";
import { cn } from "@/lib/utils";
import type { CourseProgress, LibraryEntry } from "@/lib/resources/library";
import type { StudyTotals } from "@/lib/resources/library-shape";
import { kindLabelOf, type CatalogueItem } from "@/lib/resources/types";

import { EndsSoon, OwnedCover, bandLine, shortTitle, until } from "./Cover";

/**
 * My Resources, for a student who owns something: the course they were in with
 * its rooms one tap away, their progress in figures, and their other courses.
 * No hooks: renders on the server and inside client trees alike.
 */

const n = (value: number) => value.toLocaleString("en");
const courseHref = (slug: string, tab?: string) => `/student/resources/${slug}/${tab ? `?tab=${tab}` : ""}`;

/** Each subject keeps one mark and one colour wherever its course appears. Every ink is 5:1 or better on its tint. */
const SUBJECTS: Record<string, { icon: LucideIcon; ink: string; tint: string }> = {
  Mathematics: { icon: Sigma, ink: "#1c47a8", tint: "#eaf1ff" },
  Biology: { icon: Dna, ink: "#14683a", tint: "#e6f6ec" },
  Chemistry: { icon: FlaskConical, ink: "#74389c", tint: "#f5ecfb" },
  Physics: { icon: Atom, ink: "#0b6173", tint: "#e2f4f7" },
};
const OTHER_SUBJECT = { icon: BookOpen, ink: "#1c47a8", tint: "#eaf1ff" };

export function SubjectMark({ item, large = false }: { item: CatalogueItem; large?: boolean }) {
  const { icon: Icon, ink, tint } = SUBJECTS[item.subject ?? ""] ?? OTHER_SUBJECT;
  return (
    <span
      aria-hidden
      className={cn("grid shrink-0 place-items-center rounded-[var(--ac-radius-sm)]", large ? "size-13" : "size-11")}
      style={{ background: tint, color: ink }}
    >
      <Icon className={large ? "size-6" : "size-5"} />
    </span>
  );
}

/** "142 of 6,614 questions tried", or what is waiting when nothing has been tried yet. */
function progressLine({ tried, total }: CourseProgress): string {
  if (tried > 0) return total > 0 ? `${n(Math.min(tried, total))} of ${n(total)} questions tried` : `${n(tried)} ${tried === 1 ? "question" : "questions"} tried`;
  return total > 0 ? `${n(total)} questions, none tried yet` : "No questions tried yet";
}

/** Decorative: the line beside it says the same in words. A first question already shows as a sliver. */
function ProgressBar({ course, onDark = false }: { course: CourseProgress; onDark?: boolean }) {
  if (course.total <= 0) return null;
  const share = course.tried > 0 ? Math.max(1.5, Math.min(100, (course.tried / course.total) * 100)) : 0;
  return (
    <span aria-hidden className="block h-2 w-full overflow-hidden rounded-full" style={{ background: onDark ? "var(--st-hero-line)" : "var(--st-progress-track)" }}>
      <span className="block h-full rounded-full" style={{ width: `${share}%`, background: onDark ? "var(--st-go)" : "var(--st-progress)" }} />
    </span>
  );
}

const roomLine = (course: CourseProgress) =>
  course.due > 0 ? `${n(course.due)} ready to review` : course.mistakes > 0 ? `${n(course.mistakes)} ${course.mistakes === 1 ? "mistake" : "mistakes"} to fix` : "Saved questions and reminders";

/** The course the student was in: where they are, one button to carry on, and its rooms underneath. */
export function ContinueCourse({ entry, course }: { entry: LibraryEntry; course: CourseProgress }) {
  const { item } = entry;
  const started = course.tried > 0 || entry.last !== null;
  const rooms: { tab: string; icon: LucideIcon; name: string; line: string; alert?: boolean }[] = [
    { tab: "bank", icon: BookOpenCheck, name: "Question bank", line: "One question at a time" },
    { tab: "practice", icon: Layers3, name: "Practice bank", line: "From easier to harder" },
    { tab: "mocks", icon: Timer, name: "Mock exams", line: course.examRunning ? "One is still running" : "Timed, like the real exam", alert: course.examRunning },
    { tab: "list", icon: Bookmark, name: "My list", line: roomLine(course), alert: course.due > 0 },
  ];
  return (
    <section aria-labelledby="lead-heading" className="st-card min-w-0 overflow-hidden">
      <div
        className="grid min-w-0 gap-6 p-6 sm:p-7 @3xl:grid-cols-[minmax(0,1fr)_auto] @3xl:items-end"
        style={{ background: "var(--st-hero)", color: "var(--st-hero-ink)" }}
      >
        <div className="flex min-w-0 items-start gap-4">
          <SubjectMark item={item} large />
          <div className="min-w-0 flex-1">
            <h2 id="lead-heading" className="text-sm font-semibold" style={{ color: "var(--st-hero-ink-2)" }}>
              {course.examRunning ? "Your timed paper is still running" : started ? "Pick up where you left off" : "Start here"}
            </h2>
            <p className="mt-1 text-[1.5rem] font-bold leading-tight sm:text-[1.75rem]" style={{ fontFamily: "var(--st-font-display)" }}>
              {shortTitle(item)}
            </p>
            <div className="mt-4 flex max-w-xl flex-col gap-2">
              <ProgressBar course={course} onDark />
              <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" style={{ color: "var(--st-hero-ink-2)" }}>
                <span className="tabular-nums">{progressLine(course)}</span>
                {entry.last ? (
                  <span>
                    Last used <Timestamp value={entry.last} />
                  </span>
                ) : null}
                {entry.endsInDays !== null ? <EndsSoon days={entry.endsInDays} /> : null}
              </p>
            </div>
          </div>
        </div>
        <Link href={courseHref(item.slug, course.examRunning ? "mocks" : undefined)} {...studentButton("go", "w-full px-6 @3xl:w-auto")}>
          {course.examRunning ? "Return to the paper" : started ? "Continue" : "Start"} <ArrowRight aria-hidden className="size-4" />
        </Link>
      </div>

      <nav aria-label={`Inside ${shortTitle(item)}`}>
        <ul className="grid grid-cols-2 gap-px @4xl:grid-cols-4" style={{ background: "var(--ac-line)" }}>
          {rooms.map(({ tab, icon: Icon, name, line, alert }) => (
            <li key={tab} className="min-w-0">
              <Link
                href={courseHref(item.slug, tab)}
                className="group flex h-full min-w-0 flex-col gap-2 bg-[var(--ac-surface)] p-4 transition-colors hover:bg-[var(--ac-surface-2)] sm:flex-row sm:items-center sm:gap-3 sm:p-5"
              >
                <Icon aria-hidden className="size-5 shrink-0" style={{ color: "var(--ac-navy-500)" }} />
                <span className="min-w-0">
                  <span className="block font-bold leading-snug" style={{ color: "var(--ac-ink)" }}>
                    {name}
                  </span>
                  <span className="block text-sm leading-snug" style={{ color: alert ? "var(--ac-warn)" : "var(--ac-ink-2)", fontWeight: alert ? 600 : undefined }}>
                    {line}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </section>
  );
}

/** Marks on fewer than this say little about a student, so no percentage is shown yet. */
const MARKS_FOR_A_SHARE = 20;

/** The student's own figures across every course, each one leading to the work it is about. */
export function StudyFigures({ totals }: { totals: StudyTotals }) {
  // The card opens one course's list: when more are waiting elsewhere, it says how many are there.
  const where = (most: StudyTotals["dueIn"], all: number, words: string) => (most && most.count < all ? `${n(most.count)} in ${shortTitle(most.item)}` : words);
  const metrics: Metric[] = [
    {
      id: "tried",
      label: "Questions tried",
      value: n(totals.tried),
      hint: totals.week > 0 ? `${n(totals.week)} in the last 7 days` : "None in the last 7 days",
    },
  ];
  if (totals.outOf >= MARKS_FOR_A_SHARE) {
    metrics.push({ id: "marks", label: "Marks earned", value: `${Math.round((totals.got / totals.outOf) * 100)}%`, hint: `${n(totals.got)} of ${n(totals.outOf)}` });
  }
  metrics.push(
    {
      id: "mistakes",
      label: "Mistakes to fix",
      value: n(totals.mistakes),
      hint: totals.mistakes > 0 ? where(totals.mistakesIn, totals.mistakes, "Try them again") : "Nothing to fix",
      href: totals.mistakesIn ? courseHref(totals.mistakesIn.item.slug, "list") : undefined,
    },
    {
      id: "due",
      label: "Ready to review",
      value: n(totals.due),
      hint: totals.due > 0 ? where(totals.dueIn, totals.due, "Waiting on My list") : "Nothing waiting",
      href: totals.dueIn ? courseHref(totals.dueIn.item.slug, "list") : undefined,
      tone: totals.due > 0 ? "attention" : "default",
    },
  );
  return <MetricRail metrics={metrics} />;
}

/** One owned course: the whole card opens it, and its two busiest rooms are a tap away. */
export function CourseCard({ entry, course, className }: { entry: LibraryEntry; course: CourseProgress; className?: string }) {
  const { item } = entry;
  const facts = [bandLine(item), item.details.trial || item.details.accessUntil ? kindLabelOf(item) : null].filter(Boolean).join(" · ");
  const quick = "relative z-10 inline-flex min-h-10 items-center rounded-full border border-[var(--ac-line-strong)] px-3.5 text-sm font-semibold text-[var(--ac-ink)] transition-colors hover:border-[var(--ac-navy-500)] hover:bg-[var(--ac-surface-2)]";
  return (
    <article className={cn("st-card st-card-link relative flex h-full min-w-0 flex-col gap-4 p-5 focus-within:border-[var(--ac-navy-500)]", className)}>
      <div className="flex min-w-0 items-start gap-3.5">
        <SubjectMark item={item} />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold" style={{ color: "var(--ac-ink-3)" }}>
            {facts}
          </p>
          <h3 className="text-[17px] font-bold leading-snug" style={{ fontFamily: "var(--st-font-display)" }}>
            <Link href={courseHref(item.slug)} className="text-[var(--ac-navy-900)] after:absolute after:inset-0 after:rounded-[var(--ac-radius)]">
              {shortTitle(item)}
            </Link>
          </h3>
        </div>
        <ArrowRight aria-hidden className="mt-1 size-5 shrink-0" style={{ color: "var(--ac-navy-500)" }} />
      </div>

      <div className="flex flex-col gap-2">
        <ProgressBar course={course} />
        <p className="text-sm tabular-nums" style={{ color: "var(--ac-ink-2)" }}>
          {progressLine(course)}
        </p>
        {entry.last || entry.until || course.due > 0 ? (
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs" style={{ color: "var(--ac-ink-3)" }}>
            {course.due > 0 ? <span style={{ color: "var(--ac-warn)", fontWeight: 700 }}>{n(course.due)} ready to review</span> : null}
            {entry.last ? (
              <span>
                Last used <Timestamp value={entry.last} />
              </span>
            ) : null}
            {entry.endsInDays !== null ? <EndsSoon days={entry.endsInDays} /> : entry.until ? <span>Yours until {until(entry.until)}</span> : null}
          </p>
        ) : null}
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-2">
        <Link href={courseHref(item.slug, "bank")} aria-label={`Question bank, ${shortTitle(item)}`} className={quick}>
          Question bank
        </Link>
        <Link href={courseHref(item.slug, "mocks")} aria-label={`Mock exams, ${shortTitle(item)}`} className={quick}>
          Mock exams
        </Link>
      </div>
    </article>
  );
}

/** Bundles, passes and one-year versions of courses already on the page: folded away, never lost. */
export function RepeatsList({ entries }: { entries: LibraryEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <details className="st-card group min-w-0">
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-5 py-3 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          <span className="font-bold" style={{ color: "var(--ac-ink)" }}>
            Also in your access ({entries.length})
          </span>
          <span className="block text-sm" style={{ color: "var(--ac-ink-2)" }}>
            Bundles, passes and single-year versions of the courses on this page. Your progress is the same in each.
          </span>
        </span>
        <ChevronDown aria-hidden className="size-5 shrink-0 transition-transform group-open:rotate-180" style={{ color: "var(--ac-ink-3)" }} />
      </summary>
      <ul className="grid gap-x-6 border-t px-5 py-3 @2xl:grid-cols-2" style={{ borderColor: "var(--ac-line)" }}>
        {entries.map(({ item, until: ends }) => (
          <li key={item.id} className="min-w-0">
            <Link href={courseHref(item.slug)} className="flex min-h-11 min-w-0 flex-col justify-center py-1.5 text-sm hover:underline">
              <span className="min-w-0 font-semibold" style={{ color: "var(--ac-navy-500)" }}>
                {shortTitle(item)}
              </span>
              <span style={{ color: "var(--ac-ink-3)" }}>{[kindLabelOf(item), ends ? `until ${until(ends)}` : null].filter(Boolean).join(" · ")}</span>
            </Link>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * The Home block: up to three owned covers, or one line inviting a first
 * resource. Sideways on a phone, like Your tutors.
 */
export function HomeResources({ owned, starter }: { owned: LibraryEntry[]; starter: CatalogueItem | null }) {
  if (owned.length > 0) {
    return (
      <ul className="st-scroll-x -mx-4 flex gap-3 overflow-x-auto px-4 pb-1 @3xl:mx-0 @3xl:grid @3xl:grid-cols-3 @3xl:overflow-visible @3xl:px-0">
        {owned.slice(0, 3).map((entry) => (
          <li key={entry.item.id} className="flex w-70 shrink-0 @3xl:w-auto">
            {entry.course ? <CourseCard entry={entry} course={entry.course} className="w-full" /> : <OwnedCover entry={entry} className="w-full" />}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="st-card flex min-w-0 flex-wrap items-center gap-4 overflow-hidden p-5 sm:p-6">
      <span aria-hidden className="hidden h-12 w-1 shrink-0 rounded-full sm:block" style={{ background: "var(--st-go)" }} />
      <p className="min-w-0 flex-1" style={{ color: "var(--ac-ink-2)" }}>
        <span className="font-bold" style={{ color: "var(--ac-ink)" }}>
          Mock papers and practice tests that mark themselves.
        </span>{" "}
        {starter ? `Start with ${shortTitle(starter)} to find your gaps.` : "Every part comes with a worked solution."}
      </p>
      <Link
        href={starter ? `/student/resources/${starter.slug}/` : "/student/resources/"}
        {...studentButton("primary", "shrink-0")}
      >
        {starter ? "See inside" : "Browse resources"}
      </Link>
    </div>
  );
}
