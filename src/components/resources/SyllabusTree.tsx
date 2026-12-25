import Link from "next/link";
import { ArrowRight, ChevronDown } from "lucide-react";

import { addsLine, explorerOf, glanceTiles, type ExplorerBranch, type ExplorerGroup, type ExplorerTopic } from "@/lib/resources/syllabus";
import { topicsLine, type CourseTopics, type TopicsCovered } from "@/lib/resources/topics-covered";

import { TierToggle } from "./TierToggle";

/**
 * A course page's "At a glance" tiles and its syllabus explorer ("Topics
 * covered"): server-rendered, native <details> for every fold (keyboard and
 * screen readers get them for free), plain headings and lists so the topic
 * names are indexable. Names and counts only: never a question, an answer or
 * anything else that is paid for. Rows are styled by the `rs-syl` rules in
 * resources.css, which also drive the "What Extended adds" view.
 */

const n = (x: number) => x.toLocaleString("en-US");
const plural = (x: number, word: string) => `${n(x)} ${word}${x === 1 ? "" : "s"}`;

/** Every course a page's data covers: one for a course, each included one for a bundle or pass. */
export const coursesIn = (data: TopicsCovered): CourseTopics[] => (!data ? [] : data.mode === "course" ? [data.course] : data.courses);

// Phones: two tiles a row. Wider: up to four in one row, else rows of three. The last tile of a short row grows to fill it.
const TILE_BASIS: Record<number, string> = {
  1: "sm:basis-full",
  2: "sm:basis-[calc(50%-1px)]",
  3: "sm:basis-[calc(33.333%-1px)]",
  4: "sm:basis-[calc(25%-1px)]",
};

/** The count tiles under a course heading; nothing when every count is 0. */
export function CourseGlance({ data, access }: { data: TopicsCovered; access: string }) {
  const tiles = glanceTiles(coursesIn(data));
  if (!tiles.length) return null;
  const basis = TILE_BASIS[tiles.length] ?? "sm:basis-[calc(33.333%-1px)]";
  return (
    <section aria-labelledby="glance-heading" className="mt-7">
      <h2 id="glance-heading" className="sr-only">
        At a glance
      </h2>
      <dl className="flex flex-wrap gap-px overflow-hidden rounded-2xl border border-border bg-border">
        {tiles.map((tile) => (
          <div key={tile.key} className={`min-w-0 grow basis-[calc(50%-1px)] bg-card px-4 py-3 ${basis}`}>
            <dt className="text-[11px] font-bold uppercase leading-tight tracking-[0.1em] text-muted-foreground">{tile.label}</dt>
            <dd className="mt-1 font-mono text-2xl font-bold leading-none tabular-nums tracking-[-0.02em] text-foreground">{n(tile.value)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 font-mono text-[11px] font-semibold text-muted-foreground">{access}</p>
    </section>
  );
}

type Level = 3 | 4 | 5 | 6;
const H = ({ level, className, children }: { level: Level; className: string; children: React.ReactNode }) => {
  const Tag = `h${level}` as "h3";
  return <Tag className={className}>{children}</Tag>;
};

const chevron = <ChevronDown aria-hidden className="rs-syl-chev" />;

function Tag({ label, small }: { label: string; small?: boolean }) {
  return <span className={small ? "rs-syl-tag rs-syl-tag-sm" : "rs-syl-tag"}>{label}</span>;
}

function TopicRow({ topic }: { topic: ExplorerTopic }) {
  const row = (
    <>
      <span className="rs-syl-num">{topic.number}</span>
      <span className="rs-syl-title">
        {topic.name}
        {topic.tag && <Tag label={topic.tag} />}
      </span>
      <span className="rs-syl-count">
        {n(topic.count)}
        <span aria-hidden className="rs-syl-unit">
          {" "}
          Qs
        </span>
        <span className="sr-only"> practice questions</span>
      </span>
    </>
  );
  if (!topic.subtopics.length) {
    return (
      <li data-topic data-adds={topic.adds ?? undefined}>
        <div className="rs-syl-row">
          {row}
          <span aria-hidden className="rs-syl-chev" />
        </div>
      </li>
    );
  }
  return (
    <li data-topic data-adds={topic.adds ?? undefined}>
      <details data-adds-open={topic.adds === "some" ? "" : undefined}>
        <summary className="rs-syl-row">
          {row}
          {chevron}
        </summary>
        <ul className="rs-syl-subs" aria-label={`${topic.name}: sub-topics`}>
          {topic.subtopics.map((sub, i) => (
            <li key={`${i}-${sub.title}`} data-sub data-tag={sub.tag ? "" : undefined}>
              {sub.title}
              {sub.tag && <Tag label={sub.tag} small />}
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}

function Branch({ branch, open, level }: { branch: ExplorerBranch; open: boolean; level: Level }) {
  const adds = branch.adds.topics + branch.adds.subtopics > 0;
  return (
    <details open={open} data-adds-open={adds ? "" : undefined} className="rs-syl-branch">
      <summary>
        <span className="rs-syl-bnum">{branch.number}</span>
        <H level={level} className="rs-syl-btitle">
          {branch.title}
        </H>
        <span className="rs-syl-meta">
          <span className="rs-syl-full">{`${plural(branch.topics.length, "topic")} · ${n(branch.count)} Qs`}</span>
          {adds && <span className="rs-syl-addsonly">{`+ ${addsLine(branch.adds)}`}</span>}
        </span>
        {chevron}
      </summary>
      <ol className="rs-syl-topics">
        {branch.topics.map((topic, i) => (
          <TopicRow key={`${i}-${topic.title}`} topic={topic} />
        ))}
      </ol>
    </details>
  );
}

function Group({ group, openFirst, openAll, level }: { group: ExplorerGroup; openFirst: boolean; openAll: boolean; level: Level }) {
  return (
    <div className="space-y-3">
      {group.branches.map((branch, i) => (
        <Branch key={branch.title} branch={branch} open={openAll || (openFirst && i === 0)} level={level} />
      ))}
    </div>
  );
}

/**
 * One course's tree. `open`: "auto" opens every branch of a short course and
 * only the first of a long one (DP HL has ~80 topics); "none" leaves them all
 * folded (the Family Pass and the all-access pass list every course).
 */
export function CourseTree({ course, level, open }: { course: CourseTopics; level: Level; open: "auto" | "none" }) {
  const explorer = explorerOf(course);
  const openAll = open === "auto" && course.topics <= 40;
  const grouped = explorer.groups.length > 1 || explorer.groups[0]?.label !== null;
  const { adds } = explorer;
  return (
    <div className="rs-syl">
      {adds && (
        <div className="rs-syl-bar">
          <TierToggle name={`syl-${course.slug}`} tier={adds.tier} />
          <p className="rs-syl-addsonly rs-syl-note">
            {`${adds.tier} adds ${addsLine(adds)}${adds.questions > 0 ? `, with ${plural(adds.questions, "question")} ${adds.lower} does not open.` : "."}`}
          </p>
        </div>
      )}
      {grouped ? (
        explorer.groups.map((group, g) => {
          const has = group.adds.topics + group.adds.subtopics > 0;
          return (
            <details key={group.label} open data-adds-open={has ? "" : undefined} className="rs-syl-group">
              <summary>
                <H level={level} className="rs-syl-gtitle">
                  {group.label}
                </H>
                <span className="rs-syl-meta">
                  <span className="rs-syl-full">{`${plural(group.topics, "topic")} · ${n(group.count)} Qs`}</span>
                  {has && <span className="rs-syl-addsonly">{`+ ${addsLine(group.adds)}`}</span>}
                </span>
                {chevron}
              </summary>
              <Group group={group} openFirst={open === "auto" && g === 0} openAll={openAll} level={Math.min(6, level + 1) as Level} />
            </details>
          );
        })
      ) : (
        <Group group={explorer.groups[0]} openFirst={open === "auto"} openAll={openAll} level={level} />
      )}
    </div>
  );
}

export function SyllabusExplorer({ data, note }: { data: TopicsCovered; note?: string | null }) {
  if (!data) return null;
  const courses = coursesIn(data);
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
        Every topic {data.mode === "course" ? "this course" : "it"} opens, numbered, with the number of practice questions in each. Open a topic
        to see its sub-topics. Mock papers come on top.
        {tags.includes("Extended") && ` ${what} tagged Extended are in Extended only, not in Standard.`}
        {tags.includes("HL only") && ` ${what} tagged HL only are the AHL ${what === "Topics" ? "topics" : "content"}, not in SL.`}
        {note ? ` ${note}` : ""}
      </p>

      {data.mode === "course" && (
        <div className="mt-5">
          <CourseTree course={data.course} level={3} open="auto" />
        </div>
      )}

      {data.mode === "courses" && (
        <div className="mt-5 space-y-3">
          {data.courses.map((course, i) => (
            <details key={course.slug} open={i === 0} className="rs-syl-course">
              <summary>
                <span className="min-w-0">
                  <h3 className="text-[15px] font-extrabold tracking-[-0.01em] text-foreground">{course.title}</h3>
                  <span className="font-mono text-[11px] font-semibold text-muted-foreground">{topicsLine([course])}</span>
                </span>
                {chevron}
              </summary>
              <div className="rs-syl-course-body">
                <CourseTree course={course} level={4} open={data.compact ? "none" : "auto"} />
                <Link href={`/resources/${course.slug}/`} className="mt-3 inline-flex items-center gap-1.5 text-[14px] font-bold text-primary hover:underline">
                  See {course.title} on its own <ArrowRight aria-hidden className="size-4" />
                </Link>
              </div>
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
