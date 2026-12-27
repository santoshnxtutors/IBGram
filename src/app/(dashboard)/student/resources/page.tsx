import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, FolderOpen, Library as LibraryIcon } from "lucide-react";

import "@/components/resources/resources.css";
import { EmptyInvite, NotMigrated, PageTitle, Section, Timestamp, TrackMeter, studentButton } from "@/components/student";
import { PriceTag } from "@/components/resources/Catalogue";
import { EndsSoon, MarkCircle, OwnedCover, ShelfCover, bandLine, paperFacts, shortTitle } from "@/components/resources/Cover";
import { ContinueCourse, CourseCard, RepeatsList, StudyFigures } from "@/components/resources/Library";
import { getServerUser } from "@/lib/auth/server";
import { libraryOf, type Library, type LibraryEntry } from "@/lib/resources/library";
import { byProgramme, studyTotals } from "@/lib/resources/library-shape";
import type { PriceView } from "@/lib/resources/money";
import { offeredPricesFor } from "@/lib/resources/pricing";
import { KIND_LABEL, type CatalogueItem, type ResourceKind } from "@/lib/resources/types";
import { loginPath } from "@/lib/return-to";

/**
 * My Resources. It opens on one decision: carry on with the course last used,
 * with its question bank, practice, mocks and list one tap away. Then the
 * student's figures, their other courses by programme (each course once,
 * however many passes open it), their papers, and the rest of the shelf.
 * Unowned items open the same workspace locked, with the Buy card, so buying
 * never leaves the dashboard.
 */

/** Like every other student page: back within 30 s reuses the copy instead of waiting on the server. */
export const unstable_dynamicStaleTime = 30;

const FIRST_STEP: Record<ResourceKind, string> = {
  mock: "Sit it timed, like the real exam, or one question at a time in practice mode. Every part is marked the moment you finish.",
  practice: "Answer one question at a time and check each as you go. Every part comes with a worked solution.",
  bank: "Climb the ladder one rung at a time. Passing a rung opens the next.",
  toolkit: "Work through the criteria one by one, then estimate your mark.",
  planner: "Enter your exam dates and weekly hours, and the plan builds itself week by week.",
  pass: "Everything on the shelf is open to you.",
  bundle: "Open any of its courses: each one is yours for as long as the bundle is.",
  suite: "Start on Home: it shows where you stand on each criterion and the one thing to practise next.",
};

function Lead({ item, entry, price }: { item: CatalogueItem; entry?: LibraryEntry; price?: Record<string, PriceView> }) {
  const owned = Boolean(entry);
  const started = Boolean(entry && (entry.sittings || entry.last));
  const facts = paperFacts(item);
  const href = `/student/resources/${item.slug}/`;

  return (
    <section aria-labelledby="lead-heading" className="st-card grid min-w-0 overflow-hidden @2xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <div
        className="flex min-w-0 flex-col gap-3 border-b-[3px] p-6 sm:p-7 @2xl:border-r-[3px] @2xl:border-b-0"
        style={
          owned
            ? { background: "var(--st-hero)", color: "var(--st-hero-ink)", borderColor: "var(--st-go)" }
            : { background: "var(--ac-surface-2)", color: "var(--ac-ink)", borderColor: "var(--ac-line-strong)" }
        }
      >
        <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] opacity-80">{bandLine(item)}</span>
        <span className="text-[26px] font-bold leading-tight" style={{ fontFamily: "var(--st-font-display)" }}>
          {shortTitle(item)}
        </span>
        <span className="text-sm opacity-80">
          {KIND_LABEL[item.kind]}
          {facts ? ` · ${facts}` : ""}
        </span>
        {entry?.lastScore ? (
          <span className="mt-auto self-end pt-3">
            <MarkCircle {...entry.lastScore} large />
          </span>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-col gap-3 p-6 sm:p-7">
        <h2 id="lead-heading" className="st-h2">
          {!owned ? "Not sure where to start?" : started ? "Pick up where you left off" : "Start here"}
        </h2>
        <p style={{ color: "var(--ac-ink-2)" }}>
          {!entry ? (
            <>A mock paper is the quickest way to find your gaps: one sitting, every part marked, a worked solution for each.</>
          ) : entry.sittings && entry.last ? (
            <>
              Your last sitting was <Timestamp value={entry.last} />
              {entry.lastScore ? `, ${Math.round((entry.lastScore.score / entry.lastScore.max) * 100)}%` : ""}.
            </>
          ) : entry.last ? (
            <>
              Last saved <Timestamp value={entry.last} />.
            </>
          ) : (
            FIRST_STEP[item.kind]
          )}
        </p>
        {entry && entry.best !== null ? (
          <div className="flex min-w-0 items-center gap-3">
            <TrackMeter value={entry.best} tone={entry.best >= 70 ? "ok" : "info"} className="min-w-0 flex-1" />
            <span className="shrink-0 text-sm font-semibold tabular-nums" style={{ color: "var(--ac-ink-2)" }}>
              Best {entry.best}% · {entry.sittings} {entry.sittings === 1 ? "sitting" : "sittings"}
            </span>
          </div>
        ) : null}
        {entry && entry.endsInDays !== null ? (
          <span>
            <EndsSoon days={entry.endsInDays} />
          </span>
        ) : null}
        <div className="mt-auto flex flex-wrap items-center gap-4 pt-2">
          <Link href={href} {...studentButton(owned ? "go" : "primary")}>
            {!owned ? "See inside" : started ? "Continue" : "Start"} <ArrowRight aria-hidden className="size-4" />
          </Link>
          {price ? <PriceTag prices={price} className="text-[15px] font-extrabold tabular-nums" /> : null}
        </div>
      </div>
    </section>
  );
}

/** The Family Pass: one payment, every course, two children. Bought on its own page (the Family plan), not here. */
function PassBand({ pass, price }: { pass: CatalogueItem; price: Record<string, PriceView> }) {
  return (
    <Link
      href={`/resources/${pass.slug}/`}
      className="st-card st-card-link mb-4 flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3 overflow-hidden p-5 sm:p-6"
      style={{ borderColor: "var(--ac-navy-500)" }}
    >
      <span aria-hidden className="hidden h-12 w-1 shrink-0 rounded-full sm:block" style={{ background: "var(--st-go)" }} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-[18px] font-bold" style={{ color: "var(--ac-navy-900)", fontFamily: "var(--st-font-display)" }}>
          Every course for two children, one payment
        </span>
        <span className="text-sm" style={{ color: "var(--ac-ink-2)" }}>
          {pass.summary}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-4">
        <PriceTag prices={price} className="text-[15px] font-extrabold tabular-nums" />
        <span className="inline-flex items-center gap-1.5 text-sm font-bold" style={{ color: "var(--ac-navy-500)" }}>
          See the Family Pass <ArrowRight aria-hidden className="size-4" />
        </span>
      </span>
    </Link>
  );
}

export default async function StudentResourcesPage() {
  const user = await getServerUser();
  if (!user) redirect(loginPath("/student/resources/"));

  let lib: Library;
  try {
    lib = await libraryOf(user.id);
  } catch {
    return (
      <div className="flex flex-col gap-7">
        <PageTitle title="Resources" />
        <NotMigrated what="Resources" />
      </div>
    );
  }

  const forSale = [...(lib.pass ? [lib.pass] : []), ...lib.more, ...lib.moreOther];
  const prices = forSale.length ? await offeredPricesFor(forSale) : {};
  // The lead card already shows this one.
  const rest = lib.owned.filter((entry) => entry !== lib.resume);
  const courses = byProgramme(rest.filter((entry) => entry.course));
  const papers = rest.filter((entry) => !entry.course);
  const totals = studyTotals(lib.owned);
  const shelfCount = lib.more.length + lib.moreOther.length + (lib.pass ? 1 : 0);

  return (
    <div className="@container flex flex-col gap-7 sm:gap-8">
      <PageTitle
        eyebrow={lib.hasPass ? "Your library · All-access pass" : "Your library"}
        title="Resources"
        lede={
          lib.owned.length
            ? undefined
            : "Mock papers, practice tests, question banks and planners for IB and IGCSE. Final answers mark themselves, with a worked solution for every part."
        }
        actions={
          shelfCount > 0 ? (
            <a href="#shelf" {...studentButton("ghost")}>
              Get more
            </a>
          ) : undefined
        }
      />

      {lib.empty ? (
        <EmptyInvite title="The shelf is being stocked" icon={<LibraryIcon className="size-5" />}>
          New papers and practice tests are on their way. Your tutors can share worksheets with you in the meantime.
        </EmptyInvite>
      ) : lib.resume?.course ? (
        <ContinueCourse entry={lib.resume} course={lib.resume.course} />
      ) : lib.resume ? (
        <Lead item={lib.resume.item} entry={lib.resume} />
      ) : lib.starter ? (
        <Lead item={lib.starter} price={prices[lib.starter.slug]} />
      ) : null}

      {totals && (
        <Section label="Your progress">
          <StudyFigures totals={totals} />
        </Section>
      )}

      {courses.length > 0 && (
        <Section label={lib.resume?.course ? "Your other courses" : "Your courses"} count={rest.length - papers.length} bodyClassName="flex flex-col gap-6">
          {courses.map((group) => (
            <div key={group.name} className="min-w-0">
              {courses.length > 1 ? (
                <p className="mb-3 text-sm font-bold" style={{ color: "var(--ac-ink-2)" }}>
                  {group.name}
                </p>
              ) : null}
              <ul className="grid gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
                {group.entries.map((entry) =>
                  entry.course ? (
                    <li key={entry.item.id} className="min-w-0">
                      <CourseCard entry={entry} course={entry.course} />
                    </li>
                  ) : null,
                )}
              </ul>
            </div>
          ))}
        </Section>
      )}

      {papers.length > 0 && (
        <Section label="Your papers and planners" count={papers.length}>
          <ul className="grid gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
            {papers.map((entry) => (
              <li key={entry.item.id} className="min-w-0">
                <OwnedCover entry={entry} />
              </li>
            ))}
          </ul>
        </Section>
      )}

      <RepeatsList entries={lib.repeats} />

      {shelfCount > 0 && (
        <Section label={lib.owned.length ? "Get more" : "The shelf"} id="shelf" count={shelfCount}>
          {lib.pass ? <PassBand pass={lib.pass} price={prices[lib.pass.slug] ?? {}} /> : null}
          {lib.more.length > 0 && (
            <ul className="grid gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
              {lib.more.map((item) => (
                <li key={item.id} className="min-w-0">
                  <ShelfCover
                    item={item}
                    price={<PriceTag prices={prices[item.slug] ?? {}} className="text-[15px] font-extrabold tabular-nums" />}
                  />
                </li>
              ))}
            </ul>
          )}
          {lib.moreOther.length > 0 && (
            <details className="st-card mt-4 p-5 sm:p-6">
              <summary className="cursor-pointer font-bold" style={{ color: "var(--ac-ink)" }}>
                Other options: one MYP year at a time ({lib.moreOther.length})
              </summary>
              <ul className="mt-4 grid gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
                {lib.moreOther.map((item) => (
                  <li key={item.id} className="min-w-0">
                    <ShelfCover
                      item={item}
                      price={<PriceTag prices={prices[item.slug] ?? {}} className="text-[15px] font-extrabold tabular-nums" />}
                    />
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Section>
      )}

      <Section label="From your tutors">
        <div className="st-card flex min-w-0 flex-wrap items-center gap-4 p-5 sm:p-6">
          <FolderOpen aria-hidden className="size-5 shrink-0" style={{ color: "var(--ac-navy-500)" }} />
          <p className="min-w-0 flex-1 basis-52" style={{ color: "var(--ac-ink-2)" }}>
            Worksheets, notes and recordings your tutors share are on Classes.
          </p>
          <Link href="/student/schedule/#resources" {...studentButton("ghost")}>
            Open shared files
          </Link>
        </div>
      </Section>
    </div>
  );
}
