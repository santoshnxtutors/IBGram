import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import {
  EmptyInvite,
  NotMigrated,
  PageTitle,
  Panel,
  Section,
  StatusDot,
  formatRelative,
  studentButton,
  type DotTone,
} from "@/components/student";
import { MODES, URGENCIES } from "@/app/(dashboard)/tutor/_lib/t2-data";
import { getServerUser } from "@/lib/auth/server";
import { requestStateFromStatus, type RequestState } from "@/lib/student/proposals";

import { CloseRequest } from "./_components/close-request";
import { RequestForm, type Choice } from "./_components/request-form";
import { BUDGET_BANDS, loadRequestDesk, type MyRequest } from "./request-desk";

export const metadata: Metadata = { title: "Ask for a tutor" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this tab within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the student changes runs
 * a server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

const CURRICULUM_LABEL: Record<string, string> = { IB: "IB", IGCSE: "IGCSE", BOTH: "IB and IGCSE" };

const MODE_LABEL: Record<string, string> = {
  online: "Online",
  home: "At home",
  hybrid: "Online or at home",
};

const URGENCY_LABEL: Record<string, string> = {
  immediate: "As soon as possible",
  "this-week": "This week",
  flexible: "Flexible",
};

/**
 * The family's words for a request's state. `requestStateFromStatus` decides
 * the state, so an unknown status reads as closed here exactly as it does on
 * the proposals in the Tutors page.
 */
const STATE: Record<RequestState, { label: string; tone: DotTone }> = {
  open: { label: "Open", tone: "info" },
  matched: { label: "Booked", tone: "ok" },
  closed: { label: "Closed", tone: "idle" },
};

/** A word chip: 28px tall, fully round. */
const CHIP = "inline-flex min-h-7 items-center rounded-full px-3 text-[length:var(--ac-text-sm)] font-semibold";

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** One request as a status card: what was asked, where it stands in words, and what happens next. */
function RequestCard({ request, now }: { request: MyRequest; now: Date }) {
  const state = requestStateFromStatus(request.status);
  const look = STATE[state];
  const place = request.mode === "online" ? null : [request.areaName, request.cityName].filter(Boolean).join(", ");
  const facts = [
    MODE_LABEL[request.mode] ?? request.mode,
    place,
    URGENCY_LABEL[request.urgency] ?? request.urgency,
    request.budgetBand,
  ].filter(Boolean);

  return (
    <li className="st-card flex min-w-0 flex-col gap-3 p-4 sm:p-5">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 className="text-[length:var(--ac-text-lg)] font-bold" style={{ color: "var(--ac-ink)" }}>
            {request.subjectName}
          </h3>
          <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            {CURRICULUM_LABEL[request.curriculum] ?? request.curriculum} · {request.grade} · posted{" "}
            {formatRelative(request.createdAt, now)}
          </p>
        </div>
        <span className={`${CHIP} shrink-0`} style={{ background: "var(--ac-surface-2)" }}>
          <StatusDot
            tone={look.tone}
            label={state === "closed" && request.closeReason === "found-elsewhere" ? "Closed — found elsewhere" : look.label}
          />
        </span>
      </div>

      <ul className="flex min-w-0 flex-wrap gap-2">
        {facts.map((fact) => (
          <li key={fact} className={CHIP} style={{ border: "1px solid var(--ac-line)", color: "var(--ac-ink-2)" }}>
            {fact}
          </li>
        ))}
      </ul>

      <p style={{ color: "var(--ac-ink-2)" }}>
        {request.proposals > 0 ? (
          <>
            <span className="ac-num">{plural(request.proposals, "proposal", "proposals")} so far.</span>{" "}
            <Link
              href="/student/tutors"
              className="font-semibold underline underline-offset-4"
              style={{ color: "var(--ac-navy-500)" }}
            >
              {state === "open" ? "Read and answer them" : "See them"}
            </Link>
          </>
        ) : state === "open" ? (
          "No proposals yet. Matching tutors can see it now."
        ) : (
          "No tutor proposed for this one."
        )}
      </p>

      <CloseRequest requestId={request.id} open={state === "open"} />
    </li>
  );
}

/**
 * Ask for a tutor (studentplan.md §S3) — the one place a `StudentRequest` is
 * written.
 *
 * The family says what they need once; every verified tutor whose subjects,
 * curriculum, city and mode fit sees it, masked, in their own feed and can
 * pitch for it. Those pitches land on the Tutors page, which is where they are
 * answered — this page only posts and lists.
 */
export default async function StudentRequestsPage() {
  const user = await getServerUser();
  if (!user) redirect("/login");

  const desk = await loadRequestDesk(user.id);
  const now = new Date(desk.now);

  const title = (
    <PageTitle
      title="Ask for a tutor"
      lede="Tell us what you need once. Verified tutors who teach it reply with a proposal."
      actions={
        <Link href="/student/tutors" {...studentButton("ghost")}>
          Browse tutors
        </Link>
      }
    />
  );

  // No form when the table is missing: a form whose every post fails is a
  // worse page than a sentence saying the section is not on yet.
  if (desk.state === "not-migrated") {
    return (
      <div className="flex flex-col gap-8">
        {title}
        <NotMigrated what="Requests" />
      </div>
    );
  }

  const curricula: Choice[] = [...new Set(desk.subjects.map((subject) => subject.curriculum))].map((value) => ({
    value,
    label: CURRICULUM_LABEL[value] ?? value,
  }));

  const cities: Choice[] = desk.cities.map((city) => ({
    value: city.slug,
    label: `${city.name} · ${plural(city.tutors, "tutor", "tutors")}`,
  }));

  // In person needs a city a tutor travels to. With none, offering it would
  // be a form that refuses every in-person request after the tap.
  const modes: Choice[] = [...MODES]
    .filter((mode) => mode === "online" || cities.length > 0)
    .map((value) => ({ value, label: MODE_LABEL[value] ?? value }));

  const profile = desk.profile;
  const firstMode = profile?.learningModes.find((mode) => modes.some((choice) => choice.value === mode));
  const defaults = {
    curriculum: curricula.find((choice) => choice.value === profile?.curriculum)?.value ?? curricula[0]?.value ?? "",
    grade: profile?.grade ?? "",
    mode: firstMode ?? "online",
    citySlug:
      desk.cities.find((city) => city.name.toLowerCase() === profile?.city.trim().toLowerCase())?.slug ?? "",
  };

  return (
    <div className="flex flex-col gap-8">
      {title}

      <Section id="new-request" label="New request">
        {desk.subjects.length === 0 ? (
          <EmptyInvite
            title="No verified tutor is taking requests yet"
            action={
              <Link href="/student/messages" {...studentButton("primary")}>
                Message the team
              </Link>
            }
          >
            A request only reaches verified tutors who are taking new students, and none is free right now. Tell
            our team what you need and they will find someone for you.
          </EmptyInvite>
        ) : (
          <Panel className="p-4 sm:p-6">
            <RequestForm
              curricula={curricula}
              subjects={desk.subjects.map((subject) => ({
                curriculum: subject.curriculum,
                value: subject.slug,
                label: `${subject.name} · ${plural(subject.tutors, "tutor", "tutors")}`,
              }))}
              modes={modes}
              cities={cities}
              urgencies={[...URGENCIES].map((value) => ({ value, label: URGENCY_LABEL[value] ?? value }))}
              bands={BUDGET_BANDS}
              defaults={defaults}
            />
          </Panel>
        )}
      </Section>

      <Section label="Your requests" count={desk.requests.length}>
        {desk.requests.length === 0 ? (
          // The button takes a phone user back up to the form.
          <EmptyInvite
            title="No open requests."
            action={
              <a href="#new-request" {...studentButton("ghost")}>
                Ask for a tutor
              </a>
            }
          >
            Tell us the subject and level, and we&apos;ll suggest tutors.
          </EmptyInvite>
        ) : (
          <ul className="grid gap-4 lg:grid-cols-2">
            {desk.requests.map((request) => (
              <RequestCard key={request.id} request={request} now={now} />
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
