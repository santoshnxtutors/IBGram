import Link from "next/link";
import { redirect } from "next/navigation";

import {
  EmptyInvite,
  MetricRail,
  NotMigrated,
  PageTitle,
  Panel,
  Section,
  Spine,
  StatusDot,
  TutorChip,
  Money,
  studentButton,
  type Metric,
} from "@/components/student";
import { getServerUser } from "@/lib/auth/server";
import { filterTutors, shortlistCompare, type FilterableTutor } from "@/lib/student/tutor-filters";
import { effectiveState, isTerminal } from "@/lib/student/proposals";
import { liveProposals, loadProposalInbox } from "@/lib/student/proposal-inbox";
import { loadStudentTutors, type MyTutor, type StudentTutors } from "@/lib/student/tutors-loader";

import { BookButton, type BookTarget } from "./_components/book-demo";
import { ProposalInbox } from "./_components/proposal-inbox";
import { MyTutorActions, ProposalList } from "./_components/proposal-actions";
import { SearchLogger } from "./_components/search-logger";
import {
  CURRICULA,
  DAYS,
  MODES,
  SHORTLIST_CAP,
  activeFacetCount,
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
 * Tutors (studentplan.md §5, Phase S3).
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
 * panel a plain `<form method="get">` — no controlled inputs, no submit
 * handler, and no client bundle for the part of the page that is a form.
 *
 * The four interactive leaves — book, the reply set, the viewer's clock and
 * the search log — are the only components that ship JavaScript.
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

const CURRICULUM_LABEL: Record<string, string> = {
  IB: "IB",
  IGCSE: "IGCSE",
  BOTH: "IB and IGCSE",
};

const MODE_LABEL: Record<string, string> = {
  online: "Online",
  home: "At home",
  hybrid: "Either",
};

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

/** One tick box. 44px of target, and the label is the target. */
function Tick({
  name,
  value: entry,
  label,
  checked,
}: {
  name: string;
  value: string;
  label: string;
  checked: boolean;
}) {
  return (
    <label className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2 pr-3">
      <input type="checkbox" name={name} value={entry} defaultChecked={checked} className="size-4 shrink-0" />
      <span className="min-w-0 truncate">{label}</span>
    </label>
  );
}

/**
 * A tutor this student already works with.
 *
 * Built from the set's marks rather than from `ClassRow`: that row's status
 * words are class words — "Attended", "Missed" — and a tutor is not a class.
 * The grammar is the same one `objects.tsx` documents: a spine, a sentence, a
 * qualifier, one action.
 */
function MyTutorRow({
  tutor,
  target,
  now,
}: {
  tutor: MyTutor;
  target?: BookTarget;
  now: number;
}) {
  const next = tutor.nextClassAt?.toISOString() ?? null;

  return (
    <Spine state={next ? "active" : "idle"} className="py-3.5 pr-1">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
        <div className="min-w-0 flex-1">
          <p className="ac-section">
            {next ? <WhenLocal at={next} now={now} /> : "NO CLASS BOOKED"}
          </p>
          <p className="mt-1 min-w-0 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
            {tutor.subject ?? "Tuition"}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
            <TutorChip name={tutor.displayName} photoUrl={tutor.photoUrl} className="min-w-0" />
            <StatusDot
              tone={next ? "info" : "idle"}
              label={
                next
                  ? "Scheduled"
                  : tutor.classesDone > 0
                    ? `${tutor.classesDone} ${tutor.classesDone === 1 ? "class" : "classes"} done`
                    : "No classes yet"
              }
            />
          </div>
          {tutor.lastMessage && (
            <p
              className="mt-1.5 min-w-0 truncate text-[length:var(--ac-text-sm)]"
              style={{ color: "var(--ac-ink-3)" }}
            >
              “{tutor.lastMessage}”
            </p>
          )}
        </div>
        <div className="shrink-0">
          <MyTutorActions
            tutorId={tutor.tutorId}
            tutorName={tutor.displayName}
            subject={tutor.subject}
            conversationId={tutor.conversationId}
            target={target}
          />
        </div>
      </div>
    </Spine>
  );
}

/** One tutor in the directory. Server-rendered but for the Book button. */
function DirectoryRow({
  tutor,
  shortlisted,
  shortlistFull,
  href,
  target,
}: {
  tutor: FilterableTutor;
  shortlisted: boolean;
  shortlistFull: boolean;
  href: string;
  target: BookTarget;
}) {
  return (
    <Spine state={shortlisted ? "active" : "idle"} className="py-3.5 pr-1">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <TutorChip
              name={tutor.displayName}
              subject={tutor.subjectSlugs.slice(0, 2).join(", ") || null}
              className="min-w-0"
            />
            {tutor.verified && <StatusDot tone="ok" label="Verified" />}
          </div>
          {tutor.headline && (
            <p
              className="mt-1 min-w-0 truncate text-[length:var(--ac-text-sm)]"
              style={{ color: "var(--ac-ink-2)" }}
            >
              {tutor.headline}
            </p>
          )}
          <p
            className="mt-1 min-w-0 truncate text-[length:var(--ac-text-sm)]"
            style={{ color: "var(--ac-ink-3)" }}
          >
            {[
              tutor.curricula.join(" · ") || null,
              tutor.modes.map((mode) => MODE_LABEL[mode] ?? mode).join(" · ") || null,
              tutor.experienceYears == null
                ? null
                : `${tutor.experienceYears} ${tutor.experienceYears === 1 ? "year" : "years"}`,
              // No reviews is a fact, and a known one. A rating with nothing
              // behind it is the fabrication to avoid.
              tutor.reviewCount === 0 || tutor.rating == null
                ? "No reviews yet"
                : `${tutor.rating.toFixed(1)} from ${tutor.reviewCount} ${tutor.reviewCount === 1 ? "review" : "reviews"}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {tutor.hourlyRate && (
            <span className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
              <Money amount={tutor.hourlyRate} currency={tutor.currency} /> / hour
            </span>
          )}
          <a href={`/tutor-profile/${tutor.slug}/`} target="_blank" rel="noreferrer" {...studentButton("quiet")}>
            Profile
          </a>
          {shortlisted ? (
            <Link href={href} {...studentButton("ghost")}>
              Shortlisted — remove
            </Link>
          ) : shortlistFull ? (
            <span
              className="text-[length:var(--ac-text-sm)]"
              title={`A shortlist holds ${SHORTLIST_CAP} tutors. Remove one to add another.`}
              style={{ color: "var(--ac-ink-3)" }}
            >
              Shortlist full
            </span>
          ) : (
            <Link href={href} {...studentButton("ghost")}>
              Shortlist
            </Link>
          )}
          <BookButton target={target} />
        </div>
      </div>
    </Spine>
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
  const data = await loadStudentTutors(user.id);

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
  const filters = parseFilters(raw);
  const result = filterTutors(data.directory, filters, now);
  // The typed box intersects with the facets rather than replacing them.
  const found = result.tutors.filter((tutor) => matchesQuery(tutor, query));

  const shortlistIds = parseShortlist(raw);
  const comparison = shortlistCompare(data.directory, shortlistIds);
  const share = compareHref(shortlistIds);
  const targets = bookTargets(data);

  const live = data.proposals.filter((proposal) => !isTerminal(effectiveState(proposal, now)));
  const facets = activeFacetCount(raw);

  // Both kinds of row are things waiting on the student, so they are one
  // number. Two "waiting on you" tiles that have to be added up is a tile that
  // answers no question.
  const waiting = live.length + livePitches.length;

  const metrics: Metric[] = [
    { id: "mine", label: "Your tutors", value: data.mine.length, hint: data.mine.length === 1 ? "tutor" : "tutors" },
    {
      id: "proposals",
      label: "Waiting on you",
      value: waiting,
      hint: waiting === 1 ? "proposal" : "proposals",
      tone: waiting > 0 ? "attention" : "default",
    },
    { id: "shortlist", label: "Shortlisted", value: comparison.tutors.length, hint: `of ${SHORTLIST_CAP}` },
    { id: "found", label: "Matching", value: found.length, hint: data.capped ? "or more" : "tutors" },
  ];

  return (
    <div className="flex flex-col gap-7">
      <PageTitle
        title="Tutors"
        lede="Your tutors, and every verified IB and IGCSE tutor we have — filter by what you actually need, then book a free demo. No card needed."
      />

      {!data.migrated ? (
        <NotMigrated what="The tutor directory" />
      ) : (
        <>
          <MetricRail metrics={metrics} />

          <Section label="Your tutors">
            {!data.classesMigrated && !data.messagesMigrated ? (
              <NotMigrated what="Your classes and messages" />
            ) : data.mine.length === 0 ? (
              <EmptyInvite title="No tutors yet">
                Once you have booked a demo, your tutor appears here with your next class, your last
                message and one tap to each. Find somebody below.
              </EmptyInvite>
            ) : (
              <Panel className="px-4">
                <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
                  {data.mine.map((tutor) => (
                    <li key={tutor.tutorId}>
                      <MyTutorRow tutor={tutor} target={targets[tutor.tutorId]} now={now} />
                    </li>
                  ))}
                </ul>
              </Panel>
            )}
            {data.classesMigrated && !data.messagesMigrated && (
              <p className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                The last-message line is not switched on in this environment yet.
              </p>
            )}
          </Section>

          {/*
            * Proposals a TUTOR sent, which is a different row from the demo
            * requests below: a pitch, a rate and two or three times the tutor
            * actually offered. Rendered only when there are some — a family
            * who has never posted a request has nothing to be told here, and
            * the demo section below already carries the empty state.
            */}
          {(inbox.state === "not-migrated" || pitches.length > 0) && (
            <Section label={`Proposals from tutors${livePitches.length > 0 ? ` · ${livePitches.length} waiting` : ""}`}>
              {inbox.state === "not-migrated" ? (
                <NotMigrated what="Tutor proposals" />
              ) : (
                <ProposalInbox proposals={pitches} now={now} />
              )}
            </Section>
          )}

          <Section
            label="Demos you asked for"
            action={
              <Link href="/student/messages" {...studentButton("ghost")}>
                Messages
              </Link>
            }
          >
            {!data.proposalsMigrated ? (
              <NotMigrated what="Demo requests" />
            ) : data.proposals.length === 0 ? (
              <EmptyInvite title="No proposals">
                When you ask for a tutor, their reply lands here — with the times they can teach, and one
                tap to book, decline with a reason, or ask us to keep looking.
              </EmptyInvite>
            ) : (
              <ProposalList
                proposals={data.proposals}
                targets={targets}
                // Reply opens that tutor's thread when one exists. Without this
                // the list read `threads[tutorId]` from undefined and the whole
                // page threw for any student holding a proposal.
                threads={Object.fromEntries(data.mine.map((tutor) => [tutor.tutorId, tutor.conversationId]))}
                now={now}
              />
            )}
          </Section>

          {comparison.tutors.length > 0 && (
            <Section
              label="Shortlist"
              action={
                share ? (
                  <a href={share} target="_blank" rel="noreferrer" {...studentButton("ghost")}>
                    Share the top two
                  </a>
                ) : undefined
              }
            >
              <Panel className="overflow-x-auto px-4">
                <table className="w-full min-w-0 border-collapse text-left">
                  <caption className="sr-only">
                    Your shortlisted tutors compared on the eight things parents ask about.
                  </caption>
                  <thead>
                    <tr className="border-b" style={{ borderColor: "var(--ac-line)" }}>
                      <th scope="col" className="py-3 pr-3 align-bottom">
                        <span className="ac-section">COMPARING</span>
                      </th>
                      {comparison.tutors.map((tutor) => (
                        <th key={tutor.tutorId} scope="col" className="min-w-0 py-3 pr-3 align-bottom">
                          <TutorChip name={tutor.displayName} className="min-w-0" />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {comparison.rows.map((row) => (
                      <tr key={row.key} className="border-b last:border-b-0" style={{ borderColor: "var(--ac-line)" }}>
                        <th scope="row" className="py-3 pr-3 align-top">
                          <span className="ac-section">{row.label.toUpperCase()}</span>
                        </th>
                        {row.cells.map((cell) => (
                          <td
                            key={cell.tutorId}
                            className="min-w-0 py-3 pr-3 align-top"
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
              </Panel>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                {comparison.tutors.map((tutor) => (
                  <Link
                    key={tutor.tutorId}
                    href={toggleShortlistHref(raw, "/student/tutors", tutor.tutorId)}
                    {...studentButton("quiet")}
                  >
                    Remove {tutor.displayName.split(" ")[0]}
                  </Link>
                ))}
              </div>

              {comparison.missingIds.length > 0 && (
                <p className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-warn)" }}>
                  {comparison.missingIds.length === 1 ? "One tutor" : `${comparison.missingIds.length} tutors`} on
                  this shortlist is no longer listed. That is why there {comparison.tutors.length === 1 ? "is" : "are"}{" "}
                  {comparison.tutors.length} column{comparison.tutors.length === 1 ? "" : "s"} and not more.
                </p>
              )}
            </Section>
          )}

          <Section
            label="Find a tutor"
            action={
              facets > 0 || shortlistIds.length > 0 ? (
                <Link href="/student/tutors" {...studentButton("quiet")}>
                  Clear {facets > 0 ? `${facets} filter${facets === 1 ? "" : "s"}` : "all"}
                </Link>
              ) : undefined
            }
          >
            <Panel className="p-4">
              {/* A GET form: the URL is the state, so this needs no JavaScript. */}
              <form method="get" action="/student/tutors" className="flex flex-col gap-4">
                <ZoneField />
                {shortlistIds.map((id) => (
                  <input key={id} type="hidden" name="shortlist" value={id} readOnly />
                ))}

                <div>
                  <label htmlFor="q" className="ac-section">
                    NAME OR SUBJECT
                  </label>
                  <input
                    id="q"
                    name="q"
                    defaultValue={query}
                    placeholder="Priya, or maths"
                    className="mt-1.5 min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-3 outline-none focus:border-[var(--ac-azure-500)]"
                    style={{
                      borderColor: "var(--ac-line-strong)",
                      background: "var(--ac-surface)",
                      color: "var(--ac-ink)",
                    }}
                  />
                </div>

                <fieldset className="min-w-0">
                  <legend className="ac-section">BOARD</legend>
                  <div className="flex flex-wrap">
                    {CURRICULA.map((entry) => (
                      <Tick
                        key={entry}
                        name="curriculum"
                        value={entry}
                        label={CURRICULUM_LABEL[entry] ?? entry}
                        checked={values(raw, "curriculum").includes(entry)}
                      />
                    ))}
                  </div>
                </fieldset>

                <fieldset className="min-w-0">
                  <legend className="ac-section">HOW</legend>
                  <div className="flex flex-wrap">
                    {MODES.map((entry) => (
                      <Tick
                        key={entry}
                        name="mode"
                        value={entry}
                        label={MODE_LABEL[entry] ?? entry}
                        checked={values(raw, "mode").includes(entry)}
                      />
                    ))}
                  </div>
                </fieldset>

                <FacetSelect
                  name="subject"
                  label="SUBJECT"
                  chosen={values(raw, "subject")}
                  entries={options(data.directory, (tutor) => tutor.subjectSlugs, data.labels.subjects)}
                />
                <FacetSelect
                  name="grade"
                  label="LEVEL"
                  chosen={values(raw, "grade")}
                  entries={options(data.directory, (tutor) => tutor.grades)}
                />
                <FacetSelect
                  name="city"
                  label="CITY"
                  chosen={values(raw, "city")}
                  entries={options(data.directory, (tutor) => tutor.citySlugs, data.labels.cities)}
                />
                <FacetSelect
                  name="area"
                  label="AREA"
                  chosen={values(raw, "area")}
                  entries={options(data.directory, (tutor) => tutor.areaSlugs, data.labels.areas)}
                />
                <FacetSelect
                  name="language"
                  label="LANGUAGE"
                  chosen={values(raw, "language")}
                  entries={options(data.directory, (tutor) => tutor.languages)}
                />

                <div className="flex flex-wrap gap-3">
                  <div className="min-w-0 flex-1">
                    <label htmlFor="min" className="ac-section">
                      BUDGET FROM
                    </label>
                    <input
                      id="min"
                      name="min"
                      type="number"
                      min="0"
                      step="1"
                      inputMode="numeric"
                      defaultValue={value(raw, "min") ?? ""}
                      className="mt-1.5 min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-3"
                      style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <label htmlFor="max" className="ac-section">
                      BUDGET TO
                    </label>
                    <input
                      id="max"
                      name="max"
                      type="number"
                      min="0"
                      step="1"
                      inputMode="numeric"
                      defaultValue={value(raw, "max") ?? ""}
                      className="mt-1.5 min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-3"
                      style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
                    />
                  </div>
                </div>
                <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                  Per hour, in rupees. A tutor who has not published a rate is not shown while a budget is
                  set — we would rather leave them out than guess their price.
                </p>

                <fieldset className="min-w-0">
                  <legend className="ac-section">WHEN YOU ARE FREE</legend>
                  <div className="flex flex-wrap">
                    {DAYS.map((day) => (
                      <Tick
                        key={day.value}
                        name="day"
                        value={String(day.value)}
                        label={day.label}
                        checked={values(raw, "day").includes(String(day.value))}
                      />
                    ))}
                  </div>
                  <div className="mt-1 flex flex-wrap gap-3">
                    <div className="min-w-0 flex-1">
                      <label htmlFor="from" className="ac-section">
                        FROM
                      </label>
                      <input
                        id="from"
                        name="from"
                        type="time"
                        defaultValue={value(raw, "from") ?? ""}
                        className="mt-1.5 min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-3"
                        style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <label htmlFor="to" className="ac-section">
                        TO
                      </label>
                      <input
                        id="to"
                        name="to"
                        type="time"
                        defaultValue={value(raw, "to") ?? ""}
                        className="mt-1.5 min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-3"
                        style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
                      />
                    </div>
                  </div>
                  <p className="mt-1.5 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                    In your own timezone, matched against each tutor&apos;s — including tutors teaching from
                    another country.
                  </p>
                </fieldset>

                <button type="submit" {...studentButton("primary")}>
                  Show tutors
                </button>
              </form>
            </Panel>

            <div className="mt-4">
              {result.invite || found.length === 0 ? (
                /**
                 * §S3's invite state, not a blank list. `filterTutors` returns
                 * the flag rather than leaving each surface to decide what
                 * empty means — and an empty result is the one moment a
                 * student is most likely to leave.
                 */
                <EmptyInvite
                  title="No tutor matches all of that"
                  action={
                    <Link href="/student/tutors" {...studentButton("primary")}>
                      Loosen the filters
                    </Link>
                  }
                >
                  Nobody in our list matches every filter at once. Drop the one that matters least — or
                  message the team and we will go and find somebody: that is how most of our tutors for
                  rarer subjects were hired.
                </EmptyInvite>
              ) : (
                <Panel className="px-4">
                  <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
                    {found.map((tutor) => (
                      <li key={tutor.tutorId}>
                        <DirectoryRow
                          tutor={tutor}
                          shortlisted={shortlistIds.includes(tutor.tutorId)}
                          shortlistFull={shortlistIds.length >= SHORTLIST_CAP}
                          href={toggleShortlistHref(raw, "/student/tutors", tutor.tutorId)}
                          target={targets[tutor.tutorId]!}
                        />
                      </li>
                    ))}
                  </ul>
                </Panel>
              )}

              {data.capped && (
                <p className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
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

/**
 * A multi-select of a facet's real values.
 *
 * A native `<select multiple>`, which is rung four of the ladder: it is
 * keyboard-accessible, it works with no JavaScript, it submits repeated keys
 * exactly as `parseFilters` reads them, and on a phone it opens the platform's
 * own picker. The section renders nothing when the directory has no values for
 * it — an empty "LANGUAGE" box tells a student we have no languages.
 */
function FacetSelect({
  name,
  label,
  chosen,
  entries,
}: {
  name: string;
  label: string;
  chosen: string[];
  entries: Array<{ value: string; label: string }>;
}) {
  if (entries.length === 0) return null;

  return (
    <div className="min-w-0">
      <label htmlFor={`facet-${name}`} className="ac-section">
        {label}
      </label>
      <select
        id={`facet-${name}`}
        name={name}
        multiple
        defaultValue={chosen}
        size={Math.min(5, entries.length)}
        className="mt-1.5 w-full min-w-0 rounded-[var(--ac-radius-sm)] border px-2 py-2"
        style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
      >
        {entries.map((entry) => (
          <option key={entry.value} value={entry.value}>
            {entry.label}
          </option>
        ))}
      </select>
    </div>
  );
}
