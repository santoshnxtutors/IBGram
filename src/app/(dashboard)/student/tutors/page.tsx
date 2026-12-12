import Form from "next/form";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowUpRight, BadgeCheck, CalendarClock, Heart, HeartOff, Inbox, Users } from "lucide-react";

import {
  EmptyInvite,
  JumpBar,
  Money,
  NotMigrated,
  PageTitle,
  Panel,
  PersonFace,
  Section,
  TutorChip,
  studentButton,
  type JumpLink,
} from "@/components/student";
import { getServerUser } from "@/lib/auth/server";
import { AC_MENU, SearchSelect } from "@/components/ui/search-select";
import { filterTutors, shortlistCompare, type FilterableTutor } from "@/lib/student/tutor-filters";
import { effectiveState, isTerminal } from "@/lib/student/proposals";
import { liveProposals, loadProposalInbox } from "@/lib/student/proposal-inbox";
import { loadAttainment } from "@/lib/student/home-loader";
import { loadStudentTutors, type MyTutor, type StudentTutors } from "@/lib/student/tutors-loader";
import type { AttainmentBand as Band } from "@/lib/student/week";

import { BookButton, type BookTarget } from "./_components/book-demo";
import { MoreFilters } from "./_components/more-filters";
import { ProposalInbox } from "./_components/proposal-inbox";
import { MyTutorActions, ProposalList } from "./_components/proposal-actions";
import { SearchLogger } from "./_components/search-logger";
import {
  CURRICULA,
  DAYS,
  MODES,
  SHORTLIST_CAP,
  activeFacetCount,
  bandFor,
  compareHref,
  matchesQuery,
  parseFilters,
  parseQuery,
  parseShortlist,
  toggleShortlistHref,
  value,
  values,
  type RawParams,
} from "./_components/search-params";
import { WhenLocal, ZoneField } from "./_components/viewer-clock";

/**
 * Tutors (studentplan.md §5, Phase S3; look from docs/designstudent.md §7).
 *
 * What was here was a client page with a name box and a booking modal: it
 * fetched every tutor into the browser, filtered on three string fields, and
 * the deep `Tutor` model — curriculum, level, mode, city, area, language,
 * rate, weekly availability — did no work at all. §S3 is that model finally
 * doing some.
 *
 * ## A server component, and the filters live in the URL
 *
 * The facets intersect over the whole published directory, which means they
 * have to run where the directory is. Three of them cannot honestly run
 * anywhere else: the budget compares `Decimal`s, availability crosses the
 * tutor's own timezone, and mode is folded from three booleans per location.
 *
 * Putting the state in the query string rather than in `useState` is what
 * delivers §S3's "done when": a shortlist and a comparison that *"survive a
 * reload and are shareable to a parent by link"*. It also makes the filter
 * panel a GET form with no controlled inputs. It is `next/form`, so a search
 * navigates in place instead of reloading, and without JavaScript it is an
 * ordinary GET.
 *
 * ## Every search lands on the results
 *
 * A search used to reload the page at the top, under the header and three
 * sections, so the student had to scroll back down to see what it found.
 * Every control that changes the results — the form, its sheet, "Clear
 * filters" — now ends its URL in `#find`; a shortlist toggle ends in the card
 * it toggled. The router scrolls there once the new results are on screen.
 *
 * The interactive leaves — book, the reply set, the viewer's clock, the jump
 * bar, the filter sheet and the search log — are the only components that
 * ship JavaScript.
 *
 * ## Nothing on this page is invented
 *
 * Each of the four reads carries its own "does this table exist" answer, so a
 * part-migrated environment degrades one section at a time instead of blanking
 * the page or, worse, showing a plausible empty one. Where the schema has no
 * column — a proposal's expiry, "open to others", a request's budget — the
 * page says so rather than filling it in.
 */
export const dynamic = "force-dynamic";

/**
 * Coming back to this tab within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the student changes runs
 * a server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

const MODE_LABEL: Record<string, string> = {
  online: "Online",
  home: "At home",
  hybrid: "Online or at home",
};

/** The facets kept inside "More filters". The rest sit in the open. */
const MORE_FACETS = ["grade", "city", "area", "language", "min", "max", "day", "from", "to"] as const;

/** The page itself, with the trailing slash the app redirects to anyway. */
const PAGE = "/student/tutors/";

/** A facet's real options, in the order the directory ranks them. */
function options(
  directory: readonly FilterableTutor[],
  read: (tutor: FilterableTutor) => readonly string[],
  labels: Record<string, string> = {},
): Array<{ value: string; label: string }> {
  const seen = new Set<string>();
  for (const tutor of directory) for (const entry of read(tutor)) if (entry) seen.add(entry);
  return [...seen]
    .map((entry) => ({ value: entry, label: labels[entry] ?? entry }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** The edge colour comes from theme.css (3:1 for inputs), so only the fill is set here. */
const FIELD_CLASS = "mt-1.5 block min-h-11 w-full min-w-0 rounded-[var(--ac-radius-sm)] border px-3 outline-none";
const FIELD_STYLE = { background: "var(--ac-surface)", color: "var(--ac-ink)" };

/** A word chip: 28px tall, fully round. */
const CHIP = "inline-flex min-h-7 items-center gap-1.5 rounded-full px-3 text-[length:var(--ac-text-sm)] font-semibold";
const CHIP_STYLE = { background: "var(--ac-surface-2)", color: "var(--ac-navy-700)" };

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** One single-choice facet of the GET form. */
function Facet({
  id,
  label,
  any,
  picked,
  options: list,
}: {
  id: string;
  label: string;
  any: string;
  picked: string | undefined;
  options: ReadonlyArray<{ value: string; label: string }>;
}) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="ac-section block">
        {label}
      </label>
      <SearchSelect
        id={id}
        name={id}
        label={label}
        defaultValue={picked ?? ""}
        options={[...list, { value: "", label: any, pinned: true }]}
        placeholder={any}
        searchPlaceholder={`Search ${label.toLowerCase()}`}
        className={FIELD_CLASS}
        style={FIELD_STYLE}
        menuClassName={AC_MENU}
      />
    </div>
  );
}

/** A free-text facet of the GET form. */
function TextFacet({
  id,
  label,
  type = "text",
  placeholder,
  initial,
}: {
  id: string;
  label: string;
  type?: "text" | "time";
  placeholder?: string;
  initial: string;
}) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="ac-section block">
        {label}
      </label>
      <input
        id={id}
        name={id}
        type={type}
        inputMode={type === "text" ? "numeric" : undefined}
        defaultValue={initial}
        placeholder={placeholder}
        className={`ac-num ${FIELD_CLASS}`}
        style={FIELD_STYLE}
      />
    </div>
  );
}

/**
 * A tutor this student already works with: who they are, what they teach,
 * when the next class is, the working band, and the two things a student
 * does most — message them, or buy more lessons.
 *
 * Built from the set's marks rather than from `ClassRow`: that row's status
 * words are class words — "Attended", "Missed" — and a tutor is not a class.
 */
function MyTutorCard({
  tutor,
  band,
  target,
  now,
}: {
  tutor: MyTutor;
  band: Band | null;
  target?: BookTarget;
  now: number;
}) {
  const next = tutor.nextClassAt?.toISOString() ?? null;
  const history =
    tutor.classesDone > 0 ? `${plural(tutor.classesDone, "class", "classes")} together` : "No classes yet";
  const topics = band && band.topicsTotal > 0 ? `${band.topicsCovered} of ${band.topicsTotal} topics` : null;

  return (
    <li className="st-card flex min-w-0 flex-col gap-4 p-5">
      <PersonFace name={tutor.displayName} photoUrl={tutor.photoUrl} detail={history} size={56} />

      {(tutor.subject || band) && (
        <p className="flex min-w-0 flex-wrap gap-2">
          {tutor.subject && (
            <span className={CHIP} style={CHIP_STYLE}>
              {tutor.subject}
            </span>
          )}
          {/* The working band in that subject. The topic count is what makes it more than a mood. */}
          {band && (
            <span className={`ac-num ${CHIP}`} style={CHIP_STYLE}>
              Band {Math.min(7, Math.round(band.band))}
              {topics && ` · ${topics}`}
            </span>
          )}
        </p>
      )}

      <dl className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <dt
          className="inline-flex items-center gap-2 text-[length:var(--ac-text-sm)]"
          style={{ color: "var(--ac-ink-3)" }}
        >
          <CalendarClock aria-hidden className="size-4 shrink-0" />
          Next class
        </dt>
        <dd className="ac-num min-w-0 font-semibold" style={{ color: next ? "var(--ac-ink)" : "var(--ac-ink-3)" }}>
          {next ? <WhenLocal at={next} now={now} sentence /> : "Not booked yet"}
        </dd>
      </dl>

      {tutor.lastMessage && (
        <p className="min-w-0 truncate text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          <span className="sr-only">Last message: </span>“{tutor.lastMessage}”
        </p>
      )}

      <div className="mt-auto border-t border-[var(--ac-line)] pt-4">
        <MyTutorActions
          tutorId={tutor.tutorId}
          tutorName={tutor.displayName}
          subject={tutor.subject}
          conversationId={tutor.conversationId}
          target={target}
        >
          {/* Straight to this tutor's plans, priced from their rate. */}
          <Link href={`/payment/?tutor=${encodeURIComponent(tutor.slug)}`} {...studentButton("ghost")}>
            Buy lessons
          </Link>
        </MyTutorActions>
      </div>
    </li>
  );
}

/** Add to or take off the shortlist: a heart and its word, so the state is never the fill alone. */
function ShortlistControl({
  name,
  shortlisted,
  full,
  href,
}: {
  name: string;
  shortlisted: boolean;
  full: boolean;
  href: string;
}) {
  const look = studentButton("ghost", "min-w-11 shrink-0 px-3");

  if (shortlisted) {
    return (
      <Link href={href} {...look}>
        <Heart aria-hidden className="size-4" fill="currentColor" style={{ color: "var(--ac-navy-500)" }} />
        Shortlisted
        <span className="sr-only"> — remove {name}</span>
      </Link>
    );
  }

  if (full) {
    return (
      <span
        title={`A shortlist holds ${SHORTLIST_CAP} tutors. Remove one to add another.`}
        className={`${look.className} cursor-not-allowed opacity-55`}
      >
        <HeartOff aria-hidden className="size-4" />
        Shortlist full
        <span className="sr-only">. It holds {SHORTLIST_CAP} tutors; remove one to add {name}.</span>
      </span>
    );
  }

  return (
    <Link href={href} {...look}>
      <Heart aria-hidden className="size-4" />
      Shortlist
      <span className="sr-only"> {name}</span>
    </Link>
  );
}

/**
 * One tutor in the directory: who they are, what they cost, and the two ways
 * to start — paying for lessons straight away, or a free demo first.
 *
 * The name is the link to the public profile. "Book & pay" goes to that
 * tutor's checkout (`/payment/?tutor=`), which shows their plans priced from
 * their own rate. It only appears when the tutor has published a rate;
 * without one there is nothing to charge, and the free demo leads instead.
 */
function DirectoryCard({
  tutor,
  subjects,
  shortlisted,
  shortlistFull,
  href,
  target,
}: {
  tutor: FilterableTutor;
  /** The tutor's subjects as names, not slugs. */
  subjects: string[];
  shortlisted: boolean;
  shortlistFull: boolean;
  href: string;
  target: BookTarget;
}) {
  const facts = [
    tutor.curricula.join(" · ") || null,
    tutor.modes.map((mode) => MODE_LABEL[mode] ?? mode).join(" · ") || null,
    tutor.experienceYears == null ? null : plural(tutor.experienceYears, "year", "years"),
    // No reviews is a fact, and a known one. A rating with nothing behind it
    // is the fabrication to avoid.
    tutor.reviewCount === 0 || tutor.rating == null
      ? "No reviews yet"
      : `★ ${tutor.rating.toFixed(1)} from ${plural(tutor.reviewCount, "review", "reviews")}`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <article className="st-card flex h-full min-w-0 flex-col gap-3.5 p-4 sm:p-5">
      {/* On a narrow card the heart drops under the name rather than squeezing it. */}
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <h3 className="min-w-0 flex-[1_1_14rem]">
          <a
            href={`/tutor-profile/${tutor.slug}/`}
            target="_blank"
            rel="noreferrer"
            title={`${tutor.displayName}: open profile`}
            className="-m-1.5 inline-flex min-h-11 max-w-full items-center gap-2 rounded-[var(--ac-radius-sm)] p-1.5 transition-colors hover:bg-[var(--ac-surface-2)]"
          >
            <PersonFace name={tutor.displayName} photoUrl={tutor.photoUrl} size={56} />
            <ArrowUpRight aria-hidden className="size-4 shrink-0" style={{ color: "var(--ac-ink-3)" }} />
            <span className="sr-only">, view profile (opens in a new tab)</span>
          </a>
        </h3>
        <ShortlistControl name={tutor.displayName} shortlisted={shortlisted} full={shortlistFull} href={href} />
      </div>

      {(tutor.verified || subjects.length > 0) && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          {tutor.verified && (
            <span className={CHIP} style={CHIP_STYLE}>
              <BadgeCheck aria-hidden className="size-4 shrink-0" />
              Verified
            </span>
          )}
          {subjects.length > 0 && (
            <p className="min-w-0 text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
              {subjects.slice(0, 3).join(" · ")}
              {subjects.length > 3 ? ` · +${subjects.length - 3} more` : ""}
            </p>
          )}
        </div>
      )}

      {tutor.headline && (
        <p className="line-clamp-2 min-w-0" style={{ color: "var(--ac-ink-2)" }}>
          {tutor.headline}
        </p>
      )}
      {facts && (
        <p className="min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          {facts}
        </p>
      )}

      <div className="mt-auto flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t border-[var(--ac-line)] pt-4">
        {tutor.hourlyRate ? (
          <p className="min-w-0">
            <Money
              amount={tutor.hourlyRate}
              currency={tutor.currency}
              className="st-display text-[length:var(--ac-text-lg)] font-bold"
            />
            <span className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
              {" "}
              / hour
            </span>
          </p>
        ) : (
          <p className="min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            Rate not listed yet
          </p>
        )}
        <div className="flex w-full min-w-0 gap-2 sm:w-auto">
          {tutor.hourlyRate && (
            <Link
              href={`/payment/?tutor=${encodeURIComponent(tutor.slug)}`}
              {...studentButton("primary", "flex-1 sm:flex-none")}
            >
              Book &amp; pay
            </Link>
          )}
          <BookButton
            target={target}
            label="Free demo"
            tone={tutor.hourlyRate ? "ghost" : "primary"}
            className="flex-1 sm:flex-none"
          />
        </div>
      </div>
    </article>
  );
}

/** Every published tutor, as something the booking sheet can use. */
function bookTargets(data: StudentTutors): Record<string, BookTarget> {
  const out: Record<string, BookTarget> = {};
  for (const tutor of data.directory) {
    out[tutor.tutorId] = {
      tutorId: tutor.tutorId,
      tutorName: tutor.displayName,
      subjects: tutor.subjectSlugs.map((slug) => data.labels.subjects[slug] ?? slug),
      availability: tutor.availability,
    };
  }
  return out;
}

export default async function StudentTutorsPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>;
}) {
  const user = await getServerUser();
  if (!user) redirect("/login");

  const raw = await searchParams;
  const [data, bands] = await Promise.all([loadStudentTutors(user.id), loadAttainment(user.id)]);

  // One clock for the whole page, read once — by the loader, with the data.
  // Every "is this slot still ahead" and every eyebrow below reads this same
  // instant, and a render may not call `Date.now()` itself.
  const now = data.now;

  /**
   * The real proposals, read after the directory so they share that clock.
   *
   * Sequential rather than in one `Promise.all`: this read also STAMPS
   * `viewedAt`, and "the moment the student opened it" has to be the same
   * instant the rest of the page is reasoning about — otherwise a slot can be
   * bookable by one clock and past by the other on the same screen.
   */
  const inbox = await loadProposalInbox(user.id, new Date(now));
  const pitches = inbox.state === "ready" ? inbox.proposals : [];
  const livePitches = liveProposals(pitches, now);

  const query = parseQuery(raw);
  const subjectOptions = options(data.directory, (tutor) => tutor.subjectSlugs, data.labels.subjects);
  const gradeOptions = options(data.directory, (tutor) => tutor.grades);
  const cityOptions = options(data.directory, (tutor) => tutor.citySlugs, data.labels.cities);
  const areaOptions = options(data.directory, (tutor) => tutor.areaSlugs, data.labels.areas);
  const languageOptions = options(data.directory, (tutor) => tutor.languages);
  const pickedDays = values(raw, "day");
  // Counted on the "More filters" button, so a reload shows why the list is narrow.
  const moreSet = MORE_FACETS.filter((key) => values(raw, key).length > 0).length;
  const filters = parseFilters(raw);
  const result = filterTutors(data.directory, filters, now);
  // The typed box intersects with the facets rather than replacing them.
  const found = result.tutors.filter((tutor) => matchesQuery(tutor, query));

  const shortlistIds = parseShortlist(raw);
  const comparison = shortlistCompare(data.directory, shortlistIds);
  const share = compareHref(shortlistIds);
  const targets = bookTargets(data);
  // Faces for the proposal cards, from the directory the page already read.
  const photos = Object.fromEntries(data.directory.map((tutor) => [tutor.tutorId, tutor.photoUrl ?? null]));

  const live = data.proposals.filter((proposal) => !isTerminal(effectiveState(proposal, now)));
  const facets = activeFacetCount(raw);

  // No filters, the shortlist kept: "Clear filters" is not "forget who I picked".
  const keep = shortlistIds.length > 0 ? `?${new URLSearchParams({ shortlist: shortlistIds.join(",") })}` : "";
  const clearHref = `${PAGE}${keep}#find`;
  // A new URL means new defaults. Remounting the form is what puts them in the
  // fields: a select keeps its old pick through an in-place navigation.
  const formKey = JSON.stringify(raw);

  // "Waiting on you" while something is, or while there is nothing at all.
  // Once every pitch has been answered, nothing is waiting, so it says so.
  const waiting = livePitches.length > 0 || pitches.length === 0;

  const jump: JumpLink[] = [
    { id: "your-tutors", label: "Your tutors" },
    {
      id: "waiting",
      label: waiting ? "Waiting on you" : "Proposals",
      count: livePitches.length,
      attention: livePitches.length > 0,
    },
    { id: "demos", label: "Demos", count: live.length },
    { id: "shortlist", label: "Shortlist", count: comparison.tutors.length },
    { id: "find", label: "Find a tutor" },
  ];

  return (
    <div className="flex flex-col gap-8">
      <PageTitle
        title="Tutors"
        lede="Your tutors, their proposals, and every verified IB and IGCSE tutor. Demos are free."
        actions={
          <Link href="/student/requests" {...studentButton("primary")}>
            Ask for a tutor
          </Link>
        }
      />

      {!data.migrated ? (
        <NotMigrated what="The tutor directory" />
      ) : (
        <>
          <JumpBar links={jump} />

          <Section id="your-tutors" label="Your tutors" count={data.mine.length}>
            {!data.classesMigrated && !data.messagesMigrated ? (
              <NotMigrated what="Your classes and messages" />
            ) : data.mine.length === 0 ? (
              <EmptyInvite
                title="No tutors yet"
                icon={<Users className="size-5" />}
                action={
                  <a href="#find" {...studentButton("primary")}>
                    Find a tutor
                  </a>
                }
              >
                Book a free demo and your tutor appears here, with your next class and a quick way to
                message them.
              </EmptyInvite>
            ) : (
              <ul className="grid gap-4 lg:grid-cols-2">
                {data.mine.map((tutor) => (
                  <MyTutorCard
                    key={tutor.tutorId}
                    tutor={tutor}
                    band={bandFor(bands, tutor.subject)}
                    target={targets[tutor.tutorId]}
                    now={now}
                  />
                ))}
              </ul>
            )}
            {data.classesMigrated && !data.messagesMigrated && data.mine.length > 0 && (
              <p className="mt-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                Latest messages aren&apos;t shown here yet. Open Messages to read them.
              </p>
            )}
          </Section>

          {/*
            * Proposals a TUTOR sent, which is a different row from the demo
            * requests below: a pitch, a rate and two or three times the tutor
            * actually offered.
            */}
          <Section
            id="waiting"
            label={waiting ? "Waiting on you" : "Proposals from tutors"}
            count={livePitches.length}
          >
            {inbox.state === "not-migrated" ? (
              <NotMigrated what="Tutor proposals" />
            ) : pitches.length === 0 ? (
              <EmptyInvite
                title="No proposals yet"
                icon={<Inbox className="size-5" />}
                action={
                  <Link href="/student/requests" {...studentButton("ghost")}>
                    Ask for a tutor
                  </Link>
                }
              >
                When you ask for a tutor, verified tutors who teach the subject reply here with a pitch, their
                rate and times you can book.
              </EmptyInvite>
            ) : (
              <ProposalInbox proposals={pitches} photos={photos} now={now} />
            )}
          </Section>

          <Section
            id="demos"
            label="Demos you asked for"
            count={live.length}
            action={
              <Link href="/student/messages" {...studentButton("ghost")}>
                Messages
              </Link>
            }
          >
            {!data.proposalsMigrated ? (
              <NotMigrated what="Demo requests" />
            ) : data.proposals.length === 0 ? (
              <EmptyInvite
                title="No demos yet"
                action={
                  <a href="#find" {...studentButton("ghost")}>
                    Browse tutors
                  </a>
                }
              >
                Pick a tutor and book a free demo. It shows up here with the time you asked for and the
                tutor&apos;s reply.
              </EmptyInvite>
            ) : (
              <ProposalList
                proposals={data.proposals}
                targets={targets}
                // Reply opens that tutor's thread when one exists. Without this
                // the list read `threads[tutorId]` from undefined and the whole
                // page threw for any student holding a proposal.
                threads={Object.fromEntries(data.mine.map((tutor) => [tutor.tutorId, tutor.conversationId]))}
                photos={photos}
                now={now}
              />
            )}
          </Section>

          <Section
            id="shortlist"
            label="Shortlist"
            count={comparison.tutors.length}
            action={
              share ? (
                <a href={share} target="_blank" rel="noreferrer" {...studentButton("ghost")}>
                  Share the top two
                </a>
              ) : undefined
            }
          >
            {comparison.tutors.length === 0 ? (
              <EmptyInvite
                title="Nobody on your shortlist yet"
                icon={<Heart className="size-5" />}
                action={
                  <a href="#find" {...studentButton("ghost")}>
                    Find a tutor
                  </a>
                }
              >
                Shortlist up to {SHORTLIST_CAP} tutors below to compare them here, side by side. The link to
                this page keeps your shortlist, so you can send it to a parent.
              </EmptyInvite>
            ) : (
              <>
                <Panel>
                  {/* Scrolls sideways inside the card on a phone, with the row names pinned. */}
                  <div className="st-scroll-x" role="region" aria-label="Shortlist comparison" tabIndex={0}>
                    <table className="w-full min-w-[34rem] border-collapse text-left">
                      <caption className="sr-only">
                        Your shortlisted tutors compared on the eight things parents ask about.
                      </caption>
                      <thead>
                        <tr className="border-b border-[var(--ac-line)]">
                          <th
                            scope="col"
                            className="sticky left-0 z-10 w-36 bg-[var(--ac-surface)] px-4 py-3.5 align-bottom text-[length:var(--ac-text-sm)] font-semibold"
                            style={{ color: "var(--ac-ink-3)" }}
                          >
                            Comparing
                          </th>
                          {comparison.tutors.map((tutor) => (
                            <th key={tutor.tutorId} scope="col" className="min-w-44 px-4 py-3.5 align-bottom">
                              <TutorChip name={tutor.displayName} photoUrl={tutor.photoUrl} className="min-w-0" />
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {comparison.rows.map((row) => (
                          <tr key={row.key} className="border-b border-[var(--ac-line)] last:border-b-0">
                            <th
                              scope="row"
                              className="sticky left-0 z-10 bg-[var(--ac-surface)] px-4 py-3 align-top text-[length:var(--ac-text-sm)] font-semibold"
                              style={{ color: "var(--ac-ink-2)" }}
                            >
                              {row.label}
                            </th>
                            {row.cells.map((cell) => (
                              <td
                                key={cell.tutorId}
                                className="ac-num min-w-0 px-4 py-3 align-top"
                                style={{ color: cell.value ? "var(--ac-ink)" : "var(--ac-ink-3)" }}
                              >
                                {/* A tutor who has not told us is "Not stated", never a guess. */}
                                {cell.value ?? "Not stated"}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Panel>

                <div className="mt-3 flex flex-wrap items-center gap-x-5">
                  {comparison.tutors.map((tutor) => (
                    <Link
                      key={tutor.tutorId}
                      href={`${toggleShortlistHref(raw, PAGE, tutor.tutorId)}#shortlist`}
                      {...studentButton("quiet")}
                    >
                      Remove {tutor.displayName.split(" ")[0]}
                    </Link>
                  ))}
                </div>

                {comparison.missingIds.length > 0 && (
                  <p className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-warn)" }}>
                    {comparison.missingIds.length === 1 ? "One tutor" : `${comparison.missingIds.length} tutors`} on
                    this shortlist {comparison.missingIds.length === 1 ? "is" : "are"} no longer listed. That is why
                    there{" "}
                    {comparison.tutors.length === 1 ? "is" : "are"} {comparison.tutors.length} column
                    {comparison.tutors.length === 1 ? "" : "s"} and not more.
                  </p>
                )}
              </>
            )}
          </Section>

          <Section
            id="find"
            label="Find a tutor"
            action={
              facets > 0 ? (
                <Link href={clearHref} {...studentButton("quiet")}>
                  Clear {plural(facets, "filter", "filters")}
                </Link>
              ) : undefined
            }
          >
            <Panel className="p-4 sm:p-5">
              {/* A GET form: the URL is the state. `#find` brings the student back to the results. */}
              <Form key={formKey} action={`${PAGE}#find`} className="flex flex-col gap-4">
                {shortlistIds.map((id) => (
                  <input key={id} type="hidden" name="shortlist" value={id} readOnly />
                ))}
                {/* Without the viewer's zone `parseFilters` drops the availability facet. */}
                <ZoneField />

                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  <div className="min-w-0">
                    <label htmlFor="q" className="ac-section block">
                      Tutor name
                    </label>
                    <input
                      id="q"
                      name="q"
                      type="search"
                      defaultValue={query}
                      placeholder="Search by name"
                      className={FIELD_CLASS}
                      style={FIELD_STYLE}
                    />
                  </div>
                  <Facet id="subject" label="Subject" any="All subjects" picked={values(raw, "subject")[0]} options={subjectOptions} />
                  <Facet
                    id="curriculum"
                    label="Curriculum"
                    any="Any curriculum"
                    picked={values(raw, "curriculum")[0]}
                    options={CURRICULA.map((entry) => ({ value: entry, label: entry === "BOTH" ? "IB and IGCSE" : entry }))}
                  />
                  <Facet
                    id="mode"
                    label="Lessons"
                    any="Any"
                    picked={values(raw, "mode")[0]}
                    options={MODES.map((mode) => ({ value: mode, label: MODE_LABEL[mode] ?? mode }))}
                  />
                </div>

                <div className="flex min-w-0 flex-wrap items-center gap-3">
                  {/* The other seven facets, in a sheet that stays inside this form. */}
                  <MoreFilters set={moreSet} className="flex-1 sm:flex-none">
                    <Facet id="grade" label="Grade or year" any="Any grade" picked={values(raw, "grade")[0]} options={gradeOptions} />
                    <Facet id="city" label="City" any="Any city" picked={values(raw, "city")[0]} options={cityOptions} />
                    <Facet id="area" label="Area" any="Any area" picked={values(raw, "area")[0]} options={areaOptions} />
                    <Facet id="language" label="Language" any="Any language" picked={values(raw, "language")[0]} options={languageOptions} />
                    <TextFacet id="min" label="Lowest rate per hour" placeholder="e.g. 1,000" initial={value(raw, "min") ?? ""} />
                    <TextFacet id="max" label="Highest rate per hour" placeholder="e.g. 3,000" initial={value(raw, "max") ?? ""} />

                    <fieldset className="min-w-0 sm:col-span-2">
                      <legend className="ac-section">Free on (in your time zone)</legend>
                      <div className="mt-1.5 flex flex-wrap gap-2">
                        {DAYS.map((day) => (
                          <label
                            key={day.value}
                            className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-[var(--ac-line-strong)] bg-[var(--ac-surface)] px-3.5 font-semibold has-[:checked]:border-[var(--ac-navy-500)] has-[:checked]:bg-[var(--ac-navy-50)]"
                            style={{ color: "var(--ac-ink)" }}
                          >
                            <input
                              type="checkbox"
                              name="day"
                              value={day.value}
                              defaultChecked={pickedDays.includes(String(day.value))}
                              className="size-4"
                              style={{ accentColor: "var(--ac-navy-500)" }}
                            />
                            {day.label}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    <TextFacet id="from" label="Free from" type="time" initial={value(raw, "from") ?? ""} />
                    <TextFacet id="to" label="Free until" type="time" initial={value(raw, "to") ?? ""} />
                  </MoreFilters>

                  <button type="submit" {...studentButton("primary", "flex-1 sm:flex-none")}>
                    Show tutors
                  </button>
                </div>
              </Form>
            </Panel>

            <div className="mt-5">
              {result.invite || found.length === 0 ? (
                /**
                 * §S3's invite state, not a blank list. `filterTutors` returns
                 * the flag rather than leaving each surface to decide what
                 * empty means — and an empty result is the one moment a
                 * student is most likely to leave.
                 */
                facets > 0 ? (
                  <EmptyInvite
                    title="No tutor matches every filter"
                    action={
                      <Link href={clearHref} {...studentButton("primary")}>
                        Clear all filters
                      </Link>
                    }
                  >
                    Try removing the filter that matters least. If there is still nobody, ask for a tutor
                    and our team will look for one who fits. That is how we find tutors for rarer
                    subjects.
                  </EmptyInvite>
                ) : (
                  <EmptyInvite
                    title="No tutors listed right now"
                    action={
                      <Link href="/student/requests" {...studentButton("primary")}>
                        Ask for a tutor
                      </Link>
                    }
                  >
                    Tell us the subject and level, and our team will find a tutor for you.
                  </EmptyInvite>
                )
              ) : (
                <>
                  <p className="ac-num mb-3 text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
                    {facets > 0
                      ? `${plural(found.length, "tutor matches", "tutors match")} your filters`
                      : `${plural(found.length, "tutor", "tutors")} to choose from`}
                  </p>
                  <ul className="grid gap-4 xl:grid-cols-2">
                    {found.map((tutor) => (
                      // The heart lands back on its own card, not at the top of the list.
                      <li key={tutor.tutorId} id={`tutor-${tutor.tutorId}`} className="min-w-0 scroll-mt-28">
                        <DirectoryCard
                          tutor={tutor}
                          subjects={tutor.subjectSlugs.map((slug) => data.labels.subjects[slug] ?? slug)}
                          shortlisted={shortlistIds.includes(tutor.tutorId)}
                          shortlistFull={shortlistIds.length >= SHORTLIST_CAP}
                          href={`${toggleShortlistHref(raw, PAGE, tutor.tutorId)}#tutor-${tutor.tutorId}`}
                          target={targets[tutor.tutorId]!}
                        />
                      </li>
                    ))}
                  </ul>
                </>
              )}

              {data.capped && (
                <p className="mt-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                  Showing the top {data.directory.length} tutors by rating. Narrow the filters to reach the
                  rest.
                </p>
              )}
            </div>
          </Section>

          {/* Fire-and-forget, and the count is the real one. */}
          <SearchLogger
            term={query}
            resultCount={found.length}
            city={values(raw, "city").join(", ") || null}
            curriculum={values(raw, "curriculum").join(", ") || null}
          />
        </>
      )}
    </div>
  );
}
