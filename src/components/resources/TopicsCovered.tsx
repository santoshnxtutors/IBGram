import { Fragment } from "react";
import Link from "next/link";
import { ArrowRight, ChevronDown } from "lucide-react";

import { yearLabel } from "@/lib/resources/suite-tree";
import { topicsLine, type BranchBlock, type CourseTopics, type TopicsCovered as Data } from "@/lib/resources/topics-covered";

/**
 * "Topics covered" on a sales page: server-rendered, no client JS (<details>
 * opens and closes on its own), plain headings and lists so the topic names
 * are indexable. Names and counts only.
 */

const n = (x: number) => x.toLocaleString("en-US");

function Tag({ children, strong, small }: { children: React.ReactNode; strong?: boolean; small?: boolean }) {
  return (
    <span
      className={`inline-block rounded-md border align-[1px] font-mono font-bold uppercase tracking-[0.08em] ${
        small ? "ml-1 px-1 text-[9px] leading-[1.35]" : "ml-2 px-1.5 py-px text-[10px]"
      } ${strong ? "border-primary/30 text-primary" : "border-border text-muted-foreground"}`}
    >
      {children}
    </span>
  );
}

function Topics({ branch, showYear }: { branch: BranchBlock; showYear: boolean }) {
  return (
    <ul className="divide-y divide-border">
      {branch.topics.map((topic, i) => (
        <li key={`${i}-${topic.title}`} className="flex items-start justify-between gap-4 px-4 py-2.5">
          <span className="min-w-0">
            <span className="text-[14px] font-semibold text-foreground">{topic.title}</span>
            {showYear && topic.year !== null && <Tag>{yearLabel(topic.year)}</Tag>}
            {topic.tag && <Tag strong>{topic.tag}</Tag>}
            {topic.subtopics.length > 0 && (
              <span className="mt-0.5 block text-[12.5px] leading-snug text-muted-foreground">
                {topic.subtopics.map((sub, j) => (
                  <Fragment key={`${j}-${sub.title}`}>
                    {j > 0 && " · "}
                    {sub.title}
                    {sub.tag && (
                      <Tag strong small>
                        {sub.tag}
                      </Tag>
                    )}
                  </Fragment>
                ))}
              </span>
            )}
          </span>
          <span className="shrink-0 pt-0.5 font-mono text-[13px] font-bold tabular-nums text-foreground">
            {n(topic.count)}
            <span className="sr-only"> practice questions</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Year tags only help when a course mixes years (MYP 4–5); a single-year product shows one year. */
const mixedYears = (course: CourseTopics) => new Set(course.branches.flatMap((b) => b.topics.map((t) => t.year))).size > 1;

const summaryClass =
  "flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 hover:bg-background [&::-webkit-details-marker]:hidden";
const chevron = <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />;

/** One course: its branches, each folding; all open unless the course is long (DP HL has ~80 topics). */
function Course({ course }: { course: CourseTopics }) {
  const openAll = course.topics <= 40;
  const showYear = mixedYears(course);
  return (
    <div className="mt-5 space-y-3">
      {course.branches.map((branch, i) => (
        <details key={branch.title} open={openAll || i === 0} className="group overflow-hidden rounded-2xl border border-border bg-card">
          <summary className={summaryClass}>
            <h3 className="text-[15px] font-extrabold tracking-[-0.01em] text-foreground">{branch.title}</h3>
            <span className="flex items-center gap-2 font-mono text-[11px] font-semibold text-muted-foreground">
              {`${branch.topics.length} topic${branch.topics.length === 1 ? "" : "s"} · ${n(branch.count)} Qs`}
              {chevron}
            </span>
          </summary>
          <div className="border-t border-border">
            <Topics branch={branch} showYear={showYear} />
          </div>
        </details>
      ))}
    </div>
  );
}

export function TopicsCovered({ data, note }: { data: Data; note?: string | null }) {
  if (!data) return null;
  const courses = data.mode === "course" ? [data.course] : data.courses;
  const lines = courses.flatMap((c) => c.branches.flatMap((b) => b.topics));
  const tags = [...new Set(lines.flatMap((t) => [t.tag, ...t.subtopics.map((s) => s.tag)]).filter((t): t is string => !!t))];
  // "Topics and sub-topics tagged …" once a sub-topic carries a tag.
  const what = lines.some((t) => t.subtopics.some((s) => s.tag)) ? "Topics and sub-topics" : "Topics";
  return (
    <section aria-labelledby="topics-heading" className="mt-9 border-t border-border pt-8">
      <h2 id="topics-heading" className="text-[clamp(1.6rem,1.1rem+1.4vw,2.2rem)] font-extrabold tracking-[-0.03em] text-foreground">
        Topics covered
      </h2>
      <p className="mt-2 font-mono text-[12px] font-semibold text-muted-foreground">{topicsLine(courses)}</p>
      <p className="mt-3 max-w-2xl text-[14px] leading-relaxed text-foreground/80">
        Every topic {data.mode === "course" ? "this course" : "it"} opens, with the number of practice questions in each. Mock papers come on top.
        {tags.includes("Extended") && ` ${what} tagged Extended are in Extended only, not in Standard.`}
        {tags.includes("HL only") && ` ${what} tagged HL only are the AHL ${what === "Topics" ? "topics" : "content"}, not in SL.`}
        {note ? ` ${note}` : ""}
      </p>

      {data.mode === "course" && <Course course={data.course} />}

      {data.mode === "courses" && data.compact && (
        <ul className="mt-5 divide-y divide-border rounded-2xl border border-border bg-card">
          {data.courses.map((course) => (
            <li key={course.slug}>
              <Link href={`/resources/${course.slug}/`} className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-background">
                <span className="min-w-0">
                  <span className="block text-[14px] font-bold text-foreground">{course.title}</span>
                  <span className="font-mono text-[11px] font-semibold text-muted-foreground">{topicsLine([course])}</span>
                </span>
                <ArrowRight aria-hidden className="size-4 shrink-0 text-primary" />
              </Link>
            </li>
          ))}
        </ul>
      )}

      {data.mode === "courses" && !data.compact && (
        <div className="mt-5 space-y-3">
          {data.courses.map((course, i) => (
            <details key={course.slug} open={i === 0} className="group overflow-hidden rounded-2xl border border-border bg-card">
              <summary className={summaryClass}>
                <span className="min-w-0">
                  <h3 className="text-[15px] font-extrabold tracking-[-0.01em] text-foreground">{course.title}</h3>
                  <span className="font-mono text-[11px] font-semibold text-muted-foreground">{topicsLine([course])}</span>
                </span>
                {chevron}
              </summary>
              <div className="border-t border-border">
                {course.branches.map((branch) => (
                  <div key={branch.title}>
                    <h4 className="flex items-baseline justify-between gap-3 bg-background px-4 py-2 font-mono text-[11px] font-bold uppercase tracking-[0.1em] text-muted-foreground">
                      <span>{branch.title}</span>
                      <span className="normal-case tracking-normal">{n(branch.count)} Qs</span>
                    </h4>
                    <Topics branch={branch} showYear={mixedYears(course)} />
                  </div>
                ))}
              </div>
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
